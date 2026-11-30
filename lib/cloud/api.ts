// Worker-safe API helpers for upload, email and the Web Share Target. The local routes retain
// lib/api/*; route files select these helpers only when PAPERTRAIL_RUNTIME=cloudflare.
import { z } from 'zod';
import { MAX_INGEST_BYTES, MAX_REQUEST_BYTES } from '@/lib/config';
import { decodedSizeUpperBound, jsonBodyLimit, readFormDataWithLimit, readJsonWithLimit, utf8ByteLength } from '@/lib/api/bodyLimit';
import { rejectCrossOrigin } from '@/lib/api/origin';
import { detectType } from '@/lib/extraction/detectType';
import { cloudIngestFile, type CloudIngestResult } from './ingest';

const json = (body: unknown, status: number): Response => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const acceptedFiles = new Set(['pdf', 'png', 'jpeg']);
function statusFor(results: CloudIngestResult[]): number {
  if (results.some((r) => r.status === 'created' || r.status === 'needs_review')) return 201;
  if (results.length > 0 && results.every((r) => r.status === 'duplicate')) return 200;
  if (results.some((r) => r.reasons.includes('file_too_large'))) return 413;
  return 422;
}

export async function handleCloudUpload(request: Request): Promise<Response> {
  const cross = rejectCrossOrigin(request); if (cross) return cross;
  if (!/^multipart\/form-data\s*;/i.test(request.headers.get('content-type') ?? '')) return json({ error: 'invalid_request' }, 400);
  // The whole request is capped before any file is buffered, so many valid files cannot add up.
  const read = await readFormDataWithLimit(request, MAX_REQUEST_BYTES);
  if (!read.ok) return read.reason === 'too_large' ? json({ error: 'body_too_large' }, 413) : json({ error: 'invalid_request' }, 400);
  const form = read.form;
  const files = form.getAll('files').filter((value): value is File => value instanceof File);
  if (files.length === 0) return json({ error: 'invalid_request' }, 400);
  const results: CloudIngestResult[] = [];
  for (const file of files) results.push(await cloudIngestFile({ bytes: new Uint8Array(await file.arrayBuffer()), filename: file.name || 'unnamed', source: 'upload' }));
  return json({ results }, statusFor(results));
}

const AttachmentSchema = z.strictObject({ filename: z.string().min(1), contentType: z.string().min(1), contentBase64: z.string() });
const CloudEmailSchema = z.strictObject({
  from: z.string().min(1), subject: z.string().min(1), body: z.string(), bodyFormat: z.enum(['text', 'html']).default('text'),
  receivedAt: z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'must be an ISO 8601 date').optional(),
  attachments: z.array(AttachmentSchema).default([]),
});
function base64(value: string): Uint8Array | null {
  if (value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return null;
  try { const binary = atob(value); return Uint8Array.from(binary, (c) => c.charCodeAt(0)); } catch { return null; }
}
function reject(filename: string, reason: string): CloudIngestResult { return { filename, status: 'rejected', sha256: null, receiptId: null, reasons: [reason] }; }

export async function handleCloudEmail(request: Request): Promise<Response> {
  const cross = rejectCrossOrigin(request); if (cross) return cross;
  const read = await readJsonWithLimit(request, jsonBodyLimit(MAX_REQUEST_BYTES));
  if (!read.ok) return read.reason === 'too_large' ? json({ error: 'body_too_large' }, 413) : json({ error: 'invalid_request', issues: [{ message: 'invalid JSON' }] }, 400);
  const parsed = CloudEmailSchema.safeParse(read.value);
  if (!parsed.success || (parsed.success && parsed.data.body === '' && parsed.data.attachments.length === 0)) return json({ error: 'invalid_request', issues: parsed.success ? [{ path: ['body'], message: 'body or attachments is required' }] : parsed.error.issues }, 400);
  const input = parsed.data; const sourceMeta = { email: { from: input.from, subject: input.subject, ...(input.receivedAt ? { receivedAt: input.receivedAt } : {}) } };
  // One ceiling for the body and every attachment together, checked before anything is decoded.
  if (utf8ByteLength(input.body) + input.attachments.reduce((sum, a) => sum + decodedSizeUpperBound(a.contentBase64), 0) > MAX_REQUEST_BYTES) return json({ error: 'body_too_large' }, 413);
  const results: CloudIngestResult[] = [];
  if (input.body !== '') {
    const bytes = new TextEncoder().encode(input.body);
    results.push(await cloudIngestFile({ bytes, filename: `email.${input.bodyFormat === 'html' ? 'html' : 'txt'}`, source: 'email', sourceMeta }));
  }
  for (const attachment of input.attachments) {
    const declared = attachment.contentType.split(';', 1)[0].trim().toLowerCase();
    if (!['application/pdf', 'image/png', 'image/jpeg', 'image/jpg'].includes(declared)) { results.push(reject(attachment.filename, 'unsupported_type')); continue; }
    // Reject an oversized attachment before decoding it, as the local handler does.
    if (decodedSizeUpperBound(attachment.contentBase64) > MAX_INGEST_BYTES + 3) { results.push(reject(attachment.filename, 'file_too_large')); continue; }
    const bytes = base64(attachment.contentBase64);
    if (bytes === null) { results.push(reject(attachment.filename, 'invalid_base64')); continue; }
    if (!acceptedFiles.has(detectType(bytes))) { results.push(reject(attachment.filename, 'unsupported_type')); continue; }
    results.push(await cloudIngestFile({ bytes, filename: attachment.filename, source: 'email', sourceMeta }));
  }
  return results.length === 0 ? json({ error: 'invalid_request' }, 400) : json({ results }, statusFor(results));
}

function wantsJson(request: Request, form: FormData): boolean {
  if (form.get('response') === 'json') return true;
  const accept = request.headers.get('accept') ?? '';
  return /\bapplication\/json\b/i.test(accept) && !/\btext\/html\b/i.test(accept);
}
function textDocument(parts: { title?: string; text?: string; url?: string }): string {
  const out: string[] = []; const title = parts.title?.trim() ?? ''; const text = parts.text?.trim() ?? ''; const url = parts.url?.trim() ?? '';
  if (title && title !== text) out.push(title); if (text) out.push(text); if (url) out.push(`Source: ${url}`); return out.length ? `${out.join('\n')}\n` : '';
}
function outcome(results: CloudIngestResult[]): string { for (const status of ['created', 'needs_review', 'duplicate', 'failed', 'rejected'] as const) if (results.some((r) => r.status === status)) return status; return 'empty'; }

export async function handleCloudShareTarget(request: Request): Promise<Response> {
  const cross = rejectCrossOrigin(request); if (cross) return cross;
  if (!/^multipart\/form-data\s*;/i.test(request.headers.get('content-type') ?? '')) return json({ error: 'invalid_request' }, 400);
  const read = await readFormDataWithLimit(request, MAX_REQUEST_BYTES);
  if (!read.ok) return read.reason === 'too_large' ? json({ error: 'body_too_large' }, 413) : json({ error: 'invalid_request' }, 400);
  const form = read.form;
  const results: CloudIngestResult[] = []; const sourceMeta = { share: { from: 'os_share_sheet' } };
  for (const value of form.getAll('files')) {
    if (!(value instanceof File)) continue;
    const bytes = new Uint8Array(await value.arrayBuffer());
    if (!acceptedFiles.has(detectType(bytes))) results.push(reject(value.name || 'shared', 'unsupported_type'));
    else results.push(await cloudIngestFile({ bytes, filename: value.name || 'shared', source: 'upload', sourceMeta }));
  }
  const asText = (key: string) => { const value = form.get(key); return typeof value === 'string' ? value : undefined; };
  const doc = textDocument({ title: asText('title'), text: asText('text'), url: asText('url') });
  if (doc) results.push(await cloudIngestFile({ bytes: new TextEncoder().encode(doc), filename: 'share.txt', source: 'email', sourceMeta }));
  if (wantsJson(request, form)) return json({ results, outcome: outcome(results) }, results.length === 0 ? 400 : statusFor(results));
  const stored = results.filter((r) => r.receiptId !== null); const only = stored.length === 1 ? stored[0].receiptId : null;
  return new Response(null, { status: 303, headers: { Location: only === null ? `/?shared=${outcome(results)}` : `/?receipt=${only}&shared=${outcome(results)}`, 'Cache-Control': 'no-store' } });
}
