// Reads and writes the encrypted file blob of a personal document. The bytes are already
// ciphertext here; this module only moves them. Storage reuses the receipt vault backends (local
// folder, R2, or the D1 vault_blobs table) under the `.enc` extension, keyed by the SHA-256 of the
// CIPHERTEXT. A document can therefore never share a stored file with a plaintext receipt that has
// the same content, which would have left an unencrypted copy behind.
import { isCloudflareRuntime } from '@/lib/db/driver';
import { readOriginal, removeOriginal, storeOriginal, type StoredOriginal } from '@/lib/ingest/storage';

/** D1 allows 2 MB per row. Without an R2 bucket the encrypted file must fit, with margin. */
export const D1_BLOB_LIMIT_BYTES = 2 * 1024 * 1024 - 4096;

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as unknown as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** True when the runtime has no room for a blob this large. Local disk and R2 have no such limit. */
export async function exceedsBlobLimit(byteLength: number): Promise<boolean> {
  if (!isCloudflareRuntime()) return false;
  const { getCloudflareEnv } = await import('@/lib/db/driver');
  const env = await getCloudflareEnv();
  return env.VAULT_BUCKET === undefined && byteLength > D1_BLOB_LIMIT_BYTES;
}

export async function writeEncryptedBlob(cipher: Uint8Array): Promise<StoredOriginal> {
  return storeOriginal(cipher, await sha256Hex(cipher), { ext: 'enc', mime: 'application/octet-stream' });
}

export async function discardEncryptedBlob(entry: StoredOriginal): Promise<void> {
  await removeOriginal(entry);
}

export async function readEncryptedBlob(storedPath: string): Promise<Uint8Array | null> {
  if (storedPath.startsWith('r2://') || storedPath.startsWith('d1://')) {
    const response = await readOriginal(storedPath);
    return response === null ? null : new Uint8Array(await response.arrayBuffer());
  }
  if (isCloudflareRuntime()) return null;
  const fs = await import('node:fs');
  try {
    return new Uint8Array(fs.readFileSync(storedPath));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}
