// The Cloudflare ingest handlers must refuse an oversized request before they touch any Worker
// binding, so these run with no D1 or R2 and would fail loudly if a handler got that far.
import { describe, expect, it, vi } from 'vitest';
import { handleCloudEmail, handleCloudShareTarget, handleCloudUpload } from '@/lib/cloud/api';

vi.mock('@/lib/db/driver', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db/driver')>()),
  getCloudflareEnv: async () => {
    throw new Error('the handler should have refused this request before reaching the Worker bindings');
  },
}));

const MIB = 1024 * 1024;
const pdfOf = (size: number): Buffer => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(size, 0x20)]);

function multipart(path: string, sizes: number[]): Request {
  const form = new FormData();
  sizes.forEach((size, i) => form.append('files', new File([pdfOf(size) as BlobPart], `part-${i}.pdf`, { type: 'application/pdf' })));
  return new Request(`http://localhost${path}`, { method: 'POST', body: form });
}

const jsonPost = (payload: unknown): Request =>
  new Request('http://localhost/api/ingest/email', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });

describe('Cloudflare ingest request size cap', () => {
  it('upload: 413 when files that are each under 10 MB add up past 25 MiB', async () => {
    const res = await handleCloudUpload(multipart('/api/ingest/upload', [9 * MIB, 9 * MIB, 9 * MIB]));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'body_too_large' });
  });

  it('share-target: 413 when files that are each under 10 MB add up past 25 MiB', async () => {
    const res = await handleCloudShareTarget(multipart('/api/ingest/share-target', [9 * MIB, 9 * MIB, 9 * MIB]));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'body_too_large' });
  });

  it('email: 413 when the JSON body is past the ceiling', async () => {
    const attachments = [1, 2, 3].map((n) => ({ filename: `p${n}.pdf`, contentType: 'application/pdf', contentBase64: pdfOf(9 * MIB).toString('base64') }));
    const res = await handleCloudEmail(jsonPost({ from: 'a@b.c', subject: 's', body: '', attachments }));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'body_too_large' });
  });

  it('email: counts the text body towards the same ceiling, before any attachment is decoded', async () => {
    const piece = Buffer.alloc(8_500_002, 0x20).toString('base64');
    const attachments = [1, 2, 3].map((n) => ({ filename: `p${n}.pdf`, contentType: 'application/pdf', contentBase64: piece }));
    const res = await handleCloudEmail(jsonPost({ from: 'a@b.c', subject: 's', body: 'a'.repeat(1_000_000), attachments }));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'body_too_large' });
  });

  it('email: rejects an attachment over 10 MB with file_too_large before decoding it', async () => {
    const big = pdfOf(10 * MIB + 1024).toString('base64');
    const res = await handleCloudEmail(jsonPost({ from: 'a@b.c', subject: 's', body: '', attachments: [{ filename: 'big.pdf', contentType: 'application/pdf', contentBase64: big }] }));
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ results: [{ status: 'rejected', reasons: ['file_too_large'] }] });
  });

  it('keeps the cross-origin guard and the 400 for malformed input in front of everything', async () => {
    const cross = await handleCloudUpload(new Request('http://localhost/api/ingest/upload', { method: 'POST', headers: { origin: 'https://evil.example' }, body: 'x' }));
    expect(cross.status).toBe(403);
    const bad = await handleCloudEmail(new Request('http://localhost/api/ingest/email', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{nope' }));
    expect(bad.status).toBe(400);
  });
});
