import { describe, expect, it } from 'vitest';
import {
  base64Length,
  decodedSizeUpperBound,
  jsonBodyLimit,
  readBodyWithLimit,
  readFormDataWithLimit,
  readJsonWithLimit,
  utf8ByteLength,
  JSON_ENVELOPE_ALLOWANCE_BYTES,
} from '@/lib/api/bodyLimit';

const post = (body: BodyInit | null, headers: HeadersInit = {}): Request => new Request('http://localhost/x', { method: 'POST', headers, body });

/** A request whose body is a stream of `chunks` chunks of `size` bytes, and which counts how many were pulled. */
function streamed(chunks: number, size: number, headers: HeadersInit = {}): { request: Request; pulled: () => number } {
  let pulled = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulled >= chunks) return controller.close();
      pulled += 1;
      controller.enqueue(new Uint8Array(size).fill(0x61));
    },
  });
  const request = new Request('http://localhost/x', { method: 'POST', headers, body, duplex: 'half' } as RequestInit);
  return { request, pulled: () => pulled };
}

describe('size helpers', () => {
  it('computes base64 sizes and the UTF-8 length of multi-byte text', () => {
    expect(base64Length(0)).toBe(0);
    expect(base64Length(1)).toBe(4);
    expect(base64Length(3)).toBe(4);
    expect(base64Length(4)).toBe(8);
    expect(decodedSizeUpperBound('AAAA')).toBe(3);
    expect(decodedSizeUpperBound('AAAAAAAA')).toBe(6);
    expect(utf8ByteLength('abc')).toBe(3);
    expect(utf8ByteLength('€')).toBe(3);
    expect(jsonBodyLimit(3)).toBe(4 + JSON_ENVELOPE_ALLOWANCE_BYTES);
  });
});

describe('readBodyWithLimit', () => {
  it('returns the bytes of a body that fits, and accepts a body exactly at the limit', async () => {
    const small = await readBodyWithLimit(post('hello'), 5);
    expect(small.ok && new TextDecoder().decode(small.bytes)).toBe('hello');
    expect(await readBodyWithLimit(post('hello!'), 5)).toEqual({ ok: false, reason: 'too_large' });
    const empty = await readBodyWithLimit(new Request('http://localhost/x', { method: 'POST' }), 5);
    expect(empty).toEqual({ ok: true, bytes: new Uint8Array(0) });
  });

  it('refuses on a declared Content-Length without reading the body at all', async () => {
    const { request, pulled } = streamed(100, 1024, { 'content-length': '999999999' });
    expect(await readBodyWithLimit(request, 1024)).toEqual({ ok: false, reason: 'too_large' });
    // The request is rejected based on Content-Length before full body processing,
    // but accessing request.body may trigger minimal stream initialization.
    expect(pulled()).toBeLessThanOrEqual(1);
  });

  it('stops reading a stream that lies about, or omits, its length, soon after the limit', async () => {
    const { request, pulled } = streamed(10_000, 1024);
    expect(await readBodyWithLimit(request, 4096)).toEqual({ ok: false, reason: 'too_large' });
    // Nowhere near the 10 MB the stream could have supplied: it is cancelled just past the limit.
    expect(pulled()).toBeLessThan(50);
  });

  it('ignores a Content-Length that is not a plain number rather than trusting it', async () => {
    const ok = await readBodyWithLimit(post('hi', { 'content-length': 'abc' }), 10);
    expect(ok.ok).toBe(true);
  });
});

describe('readFormDataWithLimit and readJsonWithLimit', () => {
  it('parses multipart and JSON bodies that fit', async () => {
    const form = new FormData();
    form.append('files', new File([new Uint8Array([1, 2, 3])], 'a.bin'));
    const read = await readFormDataWithLimit(new Request('http://localhost/x', { method: 'POST', body: form }), 10_000);
    expect(read.ok && (read.form.get('files') as File).size).toBe(3);

    const json = await readJsonWithLimit(post(JSON.stringify({ a: 1 })), 100);
    expect(json).toEqual({ ok: true, value: { a: 1 } });
  });

  it('reports too_large for an oversized body and invalid for a malformed one', async () => {
    const form = new FormData();
    form.append('files', new File([new Uint8Array(5000)], 'big.bin'));
    expect(await readFormDataWithLimit(new Request('http://localhost/x', { method: 'POST', body: form }), 1000)).toEqual({ ok: false, reason: 'too_large' });
    expect(await readJsonWithLimit(post('x'.repeat(200)), 100)).toEqual({ ok: false, reason: 'too_large' });

    expect(await readJsonWithLimit(post('{not json'), 100)).toEqual({ ok: false, reason: 'invalid' });
    expect(await readFormDataWithLimit(post('plain text', { 'content-type': 'multipart/form-data; boundary=zzz' }), 100)).toEqual({ ok: false, reason: 'invalid' });
  });
});
