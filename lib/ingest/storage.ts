// Original-document storage abstraction. Local mode delegates to the existing atomic filesystem
// vault. Cloudflare mode uses R2 when the VAULT_BUCKET binding is present, and falls back to
// storing BLOBs in the vault_blobs D1 table when it is absent. The path recorded in the receipts
// table (stored_path) is an opaque key that encodes the backend: `r2://…` or `d1://…`. This module
// has no static Node imports: the filesystem vault is dynamically imported only in local mode.
import { VAULT_DIR } from '@/lib/config';
import { getCloudflareEnv, isCloudflareRuntime } from '@/lib/db/driver';

export type StorageExtension = 'pdf' | 'png' | 'jpg' | 'html' | 'txt' | 'enc';
export interface StorageInfo { ext: StorageExtension; mime: string }
export interface StoredOriginal { path: string; key: string; created: boolean }

/** The content-addressed key: `<sha256>.<ext>`. Shared for both R2 and D1 blob storage. */
export function originalKey(sha256: string, ext: StorageExtension): string {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new RangeError('originalKey: sha256 must be 64 lowercase hex digits');
  return `${sha256}.${ext}`;
}

/** Converts a Uint8Array to an ArrayBuffer copy, satisfying D1 and Web Crypto's stricter typing. */
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export async function storeOriginal(
  bytes: Uint8Array,
  sha256: string,
  info: StorageInfo,
  options: { vaultDir?: string; env?: CloudflareEnv } = {},
): Promise<StoredOriginal> {
  if (!isCloudflareRuntime()) {
    const { storeInVault } = await import('./vault');
    const entry = storeInVault(bytes, sha256, info.ext, options.vaultDir ?? VAULT_DIR);
    return { path: entry.path, key: entry.path, created: entry.created };
  }
  const env = options.env ?? (await getCloudflareEnv());
  const key = originalKey(sha256, info.ext);

  if (env.VAULT_BUCKET) {
    // R2 path: preferred when the binding is configured.
    if (await env.VAULT_BUCKET.head(key)) return { path: `r2://${key}`, key, created: false };
    await env.VAULT_BUCKET.put(key, bytes, { httpMetadata: { contentType: info.mime } });
    return { path: `r2://${key}`, key, created: true };
  }

  // D1 blob path: active when VAULT_BUCKET is absent (requires migrations/d1/0003_vault_blobs.sql).
  const existing = await env.DB.prepare('SELECT 1 AS ok FROM vault_blobs WHERE storage_key = ?').bind(key).first<{ ok: number }>();
  if (existing !== null) return { path: `d1://${key}`, key, created: false };
  await env.DB.prepare('INSERT INTO vault_blobs (storage_key, mime_type, bytes) VALUES (?, ?, ?)').bind(key, info.mime, toArrayBuffer(bytes)).run();
  return { path: `d1://${key}`, key, created: true };
}

export async function removeOriginal(entry: StoredOriginal, options: { env?: CloudflareEnv } = {}): Promise<boolean> {
  if (!entry.created) return false;
  if (!isCloudflareRuntime()) {
    const { removeFromVault } = await import('./vault');
    return removeFromVault(entry.path);
  }
  const env = options.env ?? (await getCloudflareEnv());
  if (entry.path.startsWith('r2://') && env.VAULT_BUCKET) {
    await env.VAULT_BUCKET.delete(entry.key);
    return true;
  }
  if (entry.path.startsWith('d1://')) {
    await env.DB.prepare('DELETE FROM vault_blobs WHERE storage_key = ?').bind(entry.key).run();
    return true;
  }
  return false;
}

/**
 * Retrieves a stored original as a Response (Cloudflare only). Returns `null` for local paths or
 * when the key does not exist. Used by any future route that serves the original document.
 */
export async function readOriginal(storedPath: string, options: { env?: CloudflareEnv } = {}): Promise<Response | null> {
  if (!storedPath.startsWith('r2://') && !storedPath.startsWith('d1://')) return null;
  const env = options.env ?? (await getCloudflareEnv());

  if (storedPath.startsWith('r2://') && env.VAULT_BUCKET) {
    const object = await env.VAULT_BUCKET.get(storedPath.slice('r2://'.length));
    if (object === null) return null;
    const headers = new Headers();
    object.writeHttpMetadata(headers);
    headers.set('etag', object.httpEtag);
    return new Response(object.body, { status: 200, headers });
  }

  if (storedPath.startsWith('d1://')) {
    const key = storedPath.slice('d1://'.length);
    const row = await env.DB.prepare('SELECT bytes, mime_type FROM vault_blobs WHERE storage_key = ?')
      .bind(key)
      .first<{ bytes: ArrayBuffer; mime_type: string }>();
    if (row === null) return null;
    return new Response(row.bytes, { status: 200, headers: { 'Content-Type': row.mime_type } });
  }

  return null;
}
