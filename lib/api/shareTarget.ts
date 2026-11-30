// Logic of POST /api/ingest/share-target, the endpoint the OS share sheet posts to.
//
// Android and iOS post a `multipart/form-data` body built from the Web App Manifest's
// `share_target`: `files` for PDF, PNG and JPEG, and `title`, `text` and `url` for shared text
// (an emailed receipt, a confirmation page). Apple Shortcuts post the same shape over local Wi-Fi.
//
// A browser share ends in a 303 redirect so the share sheet closes and the vault opens on the new
// receipt. A client that asks for JSON (the CLI, a Shortcut that wants the result) gets the same
// `{ results }` body as the upload route.
import type { Database } from 'better-sqlite3';
import { MAX_REQUEST_BYTES } from '../config';
import { getDb } from '../db/connection';
import { readFormDataWithLimit } from './bodyLimit';
import { rejectCrossOrigin } from './origin';
import { detectType } from '../extraction/detectType';
import { ingestFile, type IngestResult } from '../ingest/ingestFile';
import { sha256 } from '../ingest/hash';

/** Types the share sheet may hand over as a file. Decided by magic bytes, not the declared type. */
const SHARE_TYPES = new Set(['pdf', 'png', 'jpeg']);

export type ShareOutcome = 'created' | 'needs_review' | 'duplicate' | 'rejected' | 'failed' | 'empty';

export interface ShareTargetDeps {
  db?: Database;
}

const json = (body: unknown, status: number): Response =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/** The receipt-shaped document a text share becomes: the shared text, with its title and source. */
export function buildSharedTextDocument(parts: { title?: string; text?: string; url?: string }): string {
  const title = parts.title?.trim() ?? '';
  const text = parts.text?.trim() ?? '';
  const url = parts.url?.trim() ?? '';
  const lines: string[] = [];
  // The title is often the merchant or email subject, so it leads, where the parsers look first.
  if (title !== '' && title !== text) lines.push(title);
  if (text !== '') lines.push(text);
  if (url !== '') lines.push(`Source: ${url}`);
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}

/** The outcome the toast reports: the most interesting status across every shared item. */
export function shareOutcome(results: IngestResult[]): ShareOutcome {
  if (results.length === 0) return 'empty';
  for (const status of ['created', 'needs_review', 'duplicate', 'failed'] as const) {
    if (results.some((r) => r.status === status)) return status;
  }
  return 'rejected';
}

/** `/?receipt=<id>&shared=<outcome>` when one receipt is identified, else `/?shared=<outcome>`. */
export function shareRedirectPath(results: IngestResult[]): string {
  const outcome = shareOutcome(results);
  const stored = results.filter((r) => r.receiptId !== null);
  const only = stored.length === 1 ? stored[0].receiptId : null;
  return only === null ? `/?shared=${outcome}` : `/?receipt=${only}&shared=${outcome}`;
}

function wantsJson(request: Request, form: FormData): boolean {
  if (form.get('response') === 'json') return true;
  const accept = request.headers.get('accept') ?? '';
  // A browser share sheet sends `text/html`, so only an explicit JSON preference opts in.
  return /\bapplication\/json\b/i.test(accept) && !/\btext\/html\b/i.test(accept);
}

/** Exported for route tests so they can inject a fresh in-memory database. */
export async function handleShareTarget(request: Request, deps: ShareTargetDeps = {}): Promise<Response> {
  const crossOrigin = rejectCrossOrigin(request);
  if (crossOrigin !== null) return crossOrigin;

  const contentType = request.headers.get('content-type') ?? '';
  if (!/^multipart\/form-data\s*;/i.test(contentType)) return json({ error: 'invalid_request' }, 400);

  // The whole request is capped before any file is buffered, so many valid files cannot add up.
  const read = await readFormDataWithLimit(request, MAX_REQUEST_BYTES);
  if (!read.ok) return read.reason === 'too_large' ? json({ error: 'body_too_large' }, 413) : json({ error: 'invalid_request' }, 400);
  const form = read.form;

  const db = deps.db ?? getDb();
  const results: IngestResult[] = [];
  const sharedMeta = { share: { from: 'os_share_sheet' } };

  for (const value of form.getAll('files')) {
    if (!(value instanceof File)) continue;
    const filename = value.name || 'shared';
    let bytes: Buffer;
    try {
      bytes = Buffer.from(await value.arrayBuffer());
    } catch {
      results.push({ filename, status: 'rejected', sha256: null, receiptId: null, reasons: ['invalid_file'] });
      continue;
    }
    if (!SHARE_TYPES.has(detectType(bytes))) {
      results.push({ filename, status: 'rejected', sha256: null, receiptId: null, reasons: ['unsupported_type'] });
      continue;
    }
    results.push(await ingestFile({ bytes, filename, source: 'upload', sourceMeta: sharedMeta, db }));
  }

  const asText = (key: string): string | undefined => {
    const value = form.get(key);
    return typeof value === 'string' ? value : undefined;
  };
  const document = buildSharedTextDocument({ title: asText('title'), text: asText('text'), url: asText('url') });
  if (document !== '') {
    const bytes = Buffer.from(document, 'utf8');
    results.push({
      ...(await ingestFile({
        bytes,
        filename: `share-${sha256(bytes).slice(0, 8)}.txt`,
        source: 'email',
        sourceMeta: sharedMeta,
        db,
      })),
    });
  }

  if (wantsJson(request, form)) {
    const outcome = shareOutcome(results);
    const status = outcome === 'created' || outcome === 'needs_review' ? 201 : outcome === 'duplicate' ? 200 : 422;
    return json({ results, outcome }, results.length === 0 ? 400 : status);
  }
  // 303 so the share sheet's POST becomes a GET of the vault: the browser shows the receipt
  // instead of a bare response body, and a reload does not re-post the share.
  return new Response(null, {
    status: 303,
    headers: { Location: shareRedirectPath(results), 'Cache-Control': 'no-store' },
  });
}
