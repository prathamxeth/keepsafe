// Cloudflare ingestion: same validation and content-addressed identity as local ingest, with pure
// Worker-safe extraction and R2/D1 persistence. Failed documents are returned as failed; there is no
// local .failed folder in a stateless Worker.
import { MAX_INGEST_BYTES } from '@/lib/config';
import { cloudFindReceiptIdByHash } from '@/lib/db/cloudQueries';
import { getCloudflareEnv, type D1Database } from '@/lib/db/driver';
import { detectType, type DetectedType } from '@/lib/extraction/detectType';
import { validateExtraction } from '@/lib/extraction/validate';
import { removeOriginal, storeOriginal } from '@/lib/ingest/storage';
import { extractCloud } from './extract';
import { cloudPersistReceipt } from './persist';

export type CloudIngestSource = 'upload' | 'email' | 'seed' | 'watcher';
export interface CloudIngestInput { bytes: Uint8Array; filename: string; source: CloudIngestSource; sourceMeta?: unknown }
export interface CloudIngestResult { filename: string; status: 'created' | 'needs_review' | 'duplicate' | 'rejected' | 'failed'; sha256: string | null; receiptId: number | null; reasons: string[] }

const CLOUD_DOC_INFO: Record<Exclude<DetectedType, 'unsupported_type'>, { ext: 'pdf' | 'png' | 'jpg' | 'html' | 'txt'; mime: string }> = {
  pdf: { ext: 'pdf', mime: 'application/pdf' },
  png: { ext: 'png', mime: 'image/png' },
  jpeg: { ext: 'jpg', mime: 'image/jpeg' },
  html: { ext: 'html', mime: 'text/html' },
  text: { ext: 'txt', mime: 'text/plain' },
};

/** Web Crypto SHA-256: available in Workers without the Node crypto module. */
async function cloudSha256(bytes: Uint8Array): Promise<string> {
  // Copy to an ArrayBuffer: Web Crypto's TypeScript type rejects a Uint8Array whose backing buffer
  // could theoretically be SharedArrayBuffer, while Workers and D1 need a normal BufferSource.
  const input = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', input));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function cloudIngestFile(input: CloudIngestInput, env?: CloudflareEnv): Promise<CloudIngestResult> {
  const result = (status: CloudIngestResult['status'], sha: string | null, id: number | null, reasons: string[]): CloudIngestResult => ({ filename: input.filename, status, sha256: sha, receiptId: id, reasons });
  if (input.bytes.length === 0) return result('rejected', null, null, ['empty_file']);
  if (input.bytes.length > MAX_INGEST_BYTES) return result('rejected', null, null, ['file_too_large']);
  const sha = await cloudSha256(input.bytes);
  const cloud = env ?? (await getCloudflareEnv());
  const existing = await cloudFindReceiptIdByHash(cloud.DB, sha);
  if (existing !== null) return result('duplicate', sha, existing, []);
  const type = detectType(input.bytes);
  if (type === 'unsupported_type') return result('rejected', sha, null, ['unsupported_type']);
  const extracted = await extractCloud(input.bytes, type);
  if (extracted.status === 'rejected') return result('rejected', sha, null, [extracted.reason]);
  if (extracted.status === 'failed') return result('failed', sha, null, [extracted.reason]);
  const validated = validateExtraction(extracted.extracted);
  if (validated.status !== 'ok') return result('failed', sha, null, validated.reasons);
  const info = CLOUD_DOC_INFO[type];
  const stored = await storeOriginal(input.bytes, sha, info, { env: cloud });
  try {
    const persisted = await cloudPersistReceipt(cloud.DB, validated, {
      sha256: sha,
      originalFilename: input.filename,
      storedPath: stored.path,
      mimeType: info.mime,
      source: input.source,
      sourceMeta: { ...((input.sourceMeta ?? {}) as object), extraction: { template: extracted.template, tiers: ['deterministic'], notes: [] } },
    });
    if (persisted.status === 'duplicate') await removeOriginal(stored, { env: cloud });
    return result(persisted.status, sha, persisted.receiptId, validated.receipt.review_reasons);
  } catch (error) {
    await removeOriginal(stored, { env: cloud }).catch(() => undefined);
    throw error;
  }
}

export async function cloudDatabase(env?: CloudflareEnv): Promise<D1Database> {
  return (env ?? (await getCloudflareEnv())).DB;
}
