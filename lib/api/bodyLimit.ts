// Bounded request-body readers for the ingest routes. `request.formData()` and `request.json()`
// buffer the whole body before any check can run, so a size check after them does not protect
// memory. These helpers refuse on a declared Content-Length first, then stop reading the stream the
// moment it passes the limit. Keep this file free of Node-only imports: the Worker bundles it too.

/** Room for the JSON envelope (from, subject, body text) around base64 attachments. */
export const JSON_ENVELOPE_ALLOWANCE_BYTES = 256 * 1024;

/** Size of a base64 string for `bytes` decoded bytes, padding included. */
export function base64Length(bytes: number): number {
  return Math.ceil(bytes / 3) * 4;
}

/** Upper bound of the bytes a base64 string decodes to, from its length alone. */
export function decodedSizeUpperBound(base64: string): number {
  return Math.floor(base64.length / 4) * 3;
}

/** Bytes a string occupies as UTF-8. Worker-safe: no Buffer. */
export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/** The stream cap for a JSON ingest body: `maxDecodedBytes` of base64 attachments plus the envelope. */
export function jsonBodyLimit(maxDecodedBytes: number): number {
  return base64Length(maxDecodedBytes) + JSON_ENVELOPE_ALLOWANCE_BYTES;
}

export type BodyRead = { ok: true; bytes: Uint8Array } | { ok: false; reason: 'too_large' | 'unreadable' };

/** Reads at most `maxBytes` of the body. Never buffers more than `maxBytes` plus one chunk. */
export async function readBodyWithLimit(request: Request, maxBytes: number): Promise<BodyRead> {
  const declared = request.headers.get('content-length');
  if (declared !== null && /^\d+$/.test(declared.trim()) && Number(declared) > maxBytes) return { ok: false, reason: 'too_large' };

  // Access body only once to avoid pulling before we decide to read.
  const body = request.body;
  if (body === null) return { ok: true, bytes: new Uint8Array(0) };

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, reason: 'too_large' };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: 'unreadable' };
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes };
}

export type FormRead = { ok: true; form: FormData } | { ok: false; reason: 'too_large' | 'invalid' };

/** A multipart body, parsed only after it is known to fit in `maxBytes`. */
export async function readFormDataWithLimit(request: Request, maxBytes: number): Promise<FormRead> {
  const body = await readBodyWithLimit(request, maxBytes);
  if (!body.ok) return { ok: false, reason: body.reason === 'too_large' ? 'too_large' : 'invalid' };
  try {
    const contentType = request.headers.get('content-type') ?? '';
    return { ok: true, form: await new Response(body.bytes as unknown as BodyInit, { headers: { 'content-type': contentType } }).formData() };
  } catch {
    return { ok: false, reason: 'invalid' };
  }
}

export type JsonRead = { ok: true; value: unknown } | { ok: false; reason: 'too_large' | 'invalid' };

/** A JSON body, parsed only after it is known to fit in `maxBytes`. */
export async function readJsonWithLimit(request: Request, maxBytes: number): Promise<JsonRead> {
  const body = await readBodyWithLimit(request, maxBytes);
  if (!body.ok) return { ok: false, reason: body.reason === 'too_large' ? 'too_large' : 'invalid' };
  try {
    return { ok: true, value: JSON.parse(new TextDecoder().decode(body.bytes)) as unknown };
  } catch {
    return { ok: false, reason: 'invalid' };
  }
}
