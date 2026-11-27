// Vault: content-addressed copies of ingested files at <VAULT_DIR>/<sha256>.<ext>.
// The extension comes from the detected type, never from the uploaded filename.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { VAULT_DIR } from '../config';
import type { DetectedType } from '../extraction/detectType';

export interface DocInfo {
  ext: 'pdf' | 'png' | 'jpg' | 'html' | 'txt' | 'enc'; // 'enc' is an encrypted personal document
  mime: string;
}

const DOC_INFO: Readonly<Record<Exclude<DetectedType, 'unsupported_type'>, DocInfo>> = {
  pdf: { ext: 'pdf', mime: 'application/pdf' },
  png: { ext: 'png', mime: 'image/png' },
  jpeg: { ext: 'jpg', mime: 'image/jpeg' },
  html: { ext: 'html', mime: 'text/html' },
  text: { ext: 'txt', mime: 'text/plain' },
};

export function docInfo(type: Exclude<DetectedType, 'unsupported_type'>): DocInfo {
  return DOC_INFO[type];
}

export interface VaultEntry {
  /** Path stored in `receipts.stored_path`. */
  path: string;
  /**
   * True when this call wrote the file. False when the same bytes were already there.
   * Only a call that created the file may remove it on rollback.
   */
  created: boolean;
}

/** `<dir>/<sha256>.<ext>`. Throws on anything but a lowercase hex SHA-256. */
export function vaultPath(sha256: string, ext: DocInfo['ext'], dir: string = VAULT_DIR): string {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new RangeError('vaultPath: sha256 must be 64 lowercase hex digits');
  return path.join(dir, `${sha256}.${ext}`);
}

/**
 * Copies bytes into the vault. The write is atomic: the bytes go to a temporary file in the
 * same directory and are then hard-linked to the final name, which fails if the name exists.
 * A reader therefore never sees a partial file, and two concurrent ingests of the same
 * bytes both end with one complete file.
 */
export function storeInVault(bytes: Uint8Array, sha256: string, ext: DocInfo['ext'], dir: string = VAULT_DIR): VaultEntry {
  const finalPath = vaultPath(sha256, ext, dir);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${sha256}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, bytes, { flag: 'wx', mode: 0o600 });
    try {
      fs.linkSync(tmp, finalPath);
      return { path: finalPath, created: true };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') return { path: finalPath, created: false };
      throw e;
    }
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** Removes a vault file. Missing files are fine. Returns true when a file was removed. */
export function removeFromVault(filePath: string): boolean {
  try {
    fs.unlinkSync(filePath);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw e;
  }
}
