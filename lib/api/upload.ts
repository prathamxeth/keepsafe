// Logic of POST /api/ingest/upload. It lives here, not in the route file, because a Next.js
// route file may only export POST, runtime and similar config names.
import type { Database } from 'better-sqlite3';
import { getDb } from '@/lib/db/connection';
import { MAX_INGEST_BYTES } from '@/lib/config';
import { rejectCrossOrigin } from '@/lib/api/origin';
import { detectType } from '@/lib/extraction/detectType';
import { ingestFile, type IngestResult } from '@/lib/ingest/ingestFile';

const UPLOAD_TYPES = new Set(['pdf', 'png', 'jpeg'] as const);

function json(body: unknown, status: number): Response {
  return Response.json(body, { status });
}

function statusFor(results: IngestResult[]): number {
  if (results.some((r) => r.status === 'created' || r.status === 'needs_review')) return 201;
  if (results.length > 0 && results.every((r) => r.status === 'duplicate')) return 200;
  if (results.some((r) => r.reasons.includes('file_too_large'))) return 413;
  return 422;
}

/** Exported for route tests so they can inject a fresh in-memory database. */
export async function handleUpload(request: Request, db?: Database): Promise<Response> {
  const crossOrigin = rejectCrossOrigin(request);
  if (crossOrigin !== null) return crossOrigin;

  const contentType = request.headers.get('content-type') ?? '';
  if (!/^multipart\/form-data\s*;/i.test(contentType)) {
    return json({ error: 'invalid_request' }, 400);
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch (error) {
    const length = Number(request.headers.get('content-length'));
    if (Number.isFinite(length) && length > MAX_INGEST_BYTES) {
      return json({ error: 'body_too_large' }, 413);
    }
    return json({ error: 'invalid_request' }, 400);
  }

  const values = form.getAll('files');
  const files = values.filter((value): value is File => value instanceof File);
  if (files.length === 0) return json({ error: 'invalid_request' }, 400);

  const database = db ?? getDb();
  const results: IngestResult[] = [];
  for (const file of files) {
    let bytes: Buffer;
    try {
      bytes = Buffer.from(await file.arrayBuffer());
    } catch {
      results.push({ filename: file.name || 'unnamed', status: 'rejected', sha256: null, receiptId: null, reasons: ['invalid_file'] });
      continue;
    }
    const detected = detectType(bytes);
    if (!UPLOAD_TYPES.has(detected as 'pdf' | 'png' | 'jpeg')) {
      results.push({ filename: file.name || 'unnamed', status: 'rejected', sha256: null, receiptId: null, reasons: ['unsupported_type'] });
      continue;
    }
    results.push(
      await ingestFile({
        bytes,
        filename: file.name || 'unnamed',
        source: 'upload',
        db: database,
      }),
    );
  }
  return json({ results }, statusFor(results));
}
