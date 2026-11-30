// Logic of POST /api/ingest/email. It lives here, not in the route file, because a Next.js
// route file may only export POST, runtime and similar config names.
import type { Database } from 'better-sqlite3';
import { z } from 'zod';
import { getDb } from '@/lib/db/connection';
import { MAX_INGEST_BYTES, MAX_REQUEST_BYTES } from '@/lib/config';
import { decodedSizeUpperBound, jsonBodyLimit, readJsonWithLimit, utf8ByteLength } from '@/lib/api/bodyLimit';
import { rejectCrossOrigin } from '@/lib/api/origin';
import { detectType } from '@/lib/extraction/detectType';
import { parseReceipt } from '@/lib/extraction/parsers';
import { normalizeText } from '@/lib/extraction/normalizeText';
import { sha256 } from '@/lib/ingest/hash';
import { ingestFile, type IngestResult } from '@/lib/ingest/ingestFile';

const AttachmentSchema = z.strictObject({
  filename: z.string().min(1),
  contentType: z.string().min(1),
  contentBase64: z.string(),
});
const EmailSchema = z.strictObject({
  from: z.string().min(1),
  subject: z.string().min(1),
  body: z.string(),
  bodyFormat: z.enum(['text', 'html']).default('text'),
  receivedAt: z.string().refine((value) => !Number.isNaN(Date.parse(value)), 'must be an ISO 8601 date').optional(),
  attachments: z.array(AttachmentSchema).default([]),
});
type EmailRequest = z.infer<typeof EmailSchema>;

function json(body: unknown, status: number): Response {
  return Response.json(body, { status });
}

function statusFor(results: IngestResult[]): number {
  if (results.some((r) => r.status === 'created' || r.status === 'needs_review')) return 201;
  if (results.length > 0 && results.every((r) => r.status === 'duplicate')) return 200;
  if (results.some((r) => r.reasons.includes('file_too_large'))) return 413;
  return 422;
}

function rejected(filename: string, reason: string): IngestResult {
  return { filename, status: 'rejected', sha256: null, receiptId: null, reasons: [reason] };
}

// Stricter than Buffer.from(..., 'base64'), which silently skips invalid characters and
// accepts truncated input. The pattern is a flat character class: a repeated group would
// overflow the regex stack on a multi-megabyte attachment.
const BASE64_CHARS_RE = /^[A-Za-z0-9+/]*={0,2}$/;
function isValidBase64(value: string): boolean {
  return value.length % 4 === 0 && BASE64_CHARS_RE.test(value);
}
function decodeBase64(value: string): Buffer | null {
  return isValidBase64(value) ? Buffer.from(value, 'base64') : null;
}

const ATTACHMENT_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/jpg']);
function contentTypeWithoutParameters(value: string): string {
  return value.split(';', 1)[0].trim().toLowerCase();
}

/**
 * Checks whether a non-empty text or HTML body contains receipt-shaped data. A greeting or
 * "your receipt is attached" has neither a total nor a line item and is rejected when an
 * attachment is present, rather than being stored as a review-only receipt.
 */
async function hasReceiptData(body: string, bodyFormat: 'text' | 'html'): Promise<boolean> {
  const bytes = Buffer.from(body, 'utf8');
  const type = bodyFormat === 'html' ? 'html' : 'text';
  const text = await normalizeText(bytes, type);
  if (text === null || text.trim() === '') return false;
  const parsed = parseReceipt(text).parsed;
  return parsed.total_minor !== null || parsed.line_items.length > 0;
}

async function parseRequest(request: Request): Promise<{ ok: true; value: EmailRequest } | { ok: false; response: Response }> {
  // The stream is cut off once it passes the cap, so an oversized JSON body is never fully buffered.
  const read = await readJsonWithLimit(request, jsonBodyLimit(MAX_REQUEST_BYTES));
  if (!read.ok) {
    return {
      ok: false,
      response: read.reason === 'too_large' ? json({ error: 'body_too_large' }, 413) : json({ error: 'invalid_request', issues: [{ message: 'invalid JSON' }] }, 400),
    };
  }
  const parsed = EmailSchema.safeParse(read.value);
  if (!parsed.success) {
    return {
      ok: false,
      response: json({ error: 'invalid_request', issues: parsed.error.issues }, 400),
    };
  }
  if (parsed.data.body === '' && parsed.data.attachments.length === 0) {
    return {
      ok: false,
      response: json({ error: 'invalid_request', issues: [{ path: ['body'], message: 'body or attachments is required' }] }, 400),
    };
  }
  return { ok: true, value: parsed.data };
}

/** Exported for route tests so they can inject a fresh in-memory database. */
export async function handleEmail(request: Request, db?: Database): Promise<Response> {
  const crossOrigin = rejectCrossOrigin(request);
  if (crossOrigin !== null) return crossOrigin;

  const parsed = await parseRequest(request);
  if (!parsed.ok) return parsed.response;
  const database = db ?? getDb();
  const input = parsed.value;
  // One ceiling for the body and every attachment together, checked before anything is decoded.
  const requested = utf8ByteLength(input.body) + input.attachments.reduce((sum, a) => sum + decodedSizeUpperBound(a.contentBase64), 0);
  if (requested > MAX_REQUEST_BYTES) return json({ error: 'body_too_large' }, 413);
  const sourceMeta = {
    email: { from: input.from, subject: input.subject, ...(input.receivedAt === undefined ? {} : { receivedAt: input.receivedAt }) },
  };
  const results: IngestResult[] = [];

  if (input.body !== '') {
    const bodyBytes = Buffer.from(input.body, 'utf8');
    // Design: the body is stored as email-<sha8>.txt or email-<sha8>.html.
    const bodyFilename = `email-${sha256(bodyBytes).slice(0, 8)}.${input.bodyFormat === 'html' ? 'html' : 'txt'}`;
    if (input.attachments.length > 0 && !(await hasReceiptData(input.body, input.bodyFormat))) {
      results.push(rejected(bodyFilename, 'no_receipt_in_body'));
    } else {
      results.push(
        await ingestFile({
          bytes: bodyBytes,
          filename: bodyFilename,
          source: 'email',
          sourceMeta,
          db: database,
        }),
      );
    }
  }

  for (const attachment of input.attachments) {
    const filename = attachment.filename;
    const declaredType = contentTypeWithoutParameters(attachment.contentType);
    if (!ATTACHMENT_TYPES.has(declaredType)) {
      results.push(rejected(filename, 'unsupported_type'));
      continue;
    }
    // Reject an oversized attachment before decoding it, so it never takes 10 MB+ of memory.
    if (decodedSizeUpperBound(attachment.contentBase64) > MAX_INGEST_BYTES + 3) {
      results.push(rejected(filename, 'file_too_large'));
      continue;
    }
    const bytes = decodeBase64(attachment.contentBase64);
    if (bytes === null) {
      results.push(rejected(filename, 'invalid_base64'));
      continue;
    }
    // The declared content type is only a hint. The magic bytes decide, so a text file
    // labelled application/pdf is rejected instead of being stored as a text receipt.
    const detected = detectType(bytes);
    if (detected !== 'pdf' && detected !== 'png' && detected !== 'jpeg') {
      results.push(rejected(filename, 'unsupported_type'));
      continue;
    }
    results.push(await ingestFile({ bytes, filename, source: 'email', sourceMeta, db: database }));
  }

  if (results.length === 0) return json({ error: 'invalid_request' }, 400);
  return json({ results }, statusFor(results));
}

export { EmailSchema, AttachmentSchema, decodeBase64, hasReceiptData };
