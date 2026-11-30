// Logic of GET and POST /api/vault/backup. It lives here because a Next.js route file may only export HTTP method
// handlers. `store` is injectable for tests.
//
// Neither direction takes a Vault Password. A backup holds ciphertext, the public key record and receipt details, so
// the server can build and read it without a secret. The browser checks a backup against the stored key record before
// it sends the file (components/vaultBackupFlow.ts). This module checks the file's own integrity and that the file
// belongs to this safe.
import { BackupStorageError, buildSafeBackup, checkRestoreIdentity, restoreSafeBackup } from '@/lib/documents/backup';
import { openDocumentStore, type SqlStore } from '@/lib/documents/store';
import { type BackupArchive, BackupFormatError, backupFileName, MAX_BACKUP_CHARACTERS, parseBackup, sealBackup } from '@/lib/security/vaultBackup';
import { rejectCrossOrigin } from './origin';
import { rejectPassphraseHeader } from './passphraseGuard';

export interface VaultBackupDeps {
  store?: SqlStore;
}

const json = (body: unknown, status: number): Response => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const tooLarge = (): Response => json({ error: 'backup_too_large', message: 'This backup is too large to handle in one go.' }, 413);
const storeOf = (deps: VaultBackupDeps): Promise<SqlStore> => (deps.store ? Promise.resolve(deps.store) : openDocumentStore());

/** GET /api/vault/backup: the whole safe as one .keepsafe.json file. */
export async function handleExportVaultBackup(request: Request, deps: VaultBackupDeps = {}): Promise<Response> {
  const cross = rejectCrossOrigin(request);
  if (cross !== null) return cross;
  const forbidden = rejectPassphraseHeader(request);
  if (forbidden !== null) return forbidden;
  const now = new Date();
  try {
    const content = await buildSafeBackup(await storeOf(deps), now);
    // Browser-encrypted documents can only be opened with the stored key record. Without it the file could never be restored.
    if (content.vault.envelope === null && content.documents.some((document) => document.ciphertext_kind === 'payload')) {
      return json({ error: 'cannot_verify_safe', message: 'This safe has documents but no saved key record, so a backup could not be restored.' }, 409);
    }
    const text = await sealBackup(content);
    if (text.length > MAX_BACKUP_CHARACTERS) return tooLarge();
    return new Response(text, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${backupFileName(now)}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    if (error instanceof BackupStorageError) {
      return json({ error: 'backup_incomplete', message: 'Some encrypted files are missing from storage, so a complete backup cannot be made.' }, 500);
    }
    return json({ error: 'backup_failed', message: 'The backup could not be made.' }, 500);
  }
}

/** POST /api/vault/backup: adds what the safe is missing from a backup. Items already in the safe are skipped. */
export async function handleImportVaultBackup(request: Request, deps: VaultBackupDeps = {}): Promise<Response> {
  const cross = rejectCrossOrigin(request);
  if (cross !== null) return cross;
  const forbidden = rejectPassphraseHeader(request);
  if (forbidden !== null) return forbidden;
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BACKUP_CHARACTERS) return tooLarge();
  let text: string;
  try {
    text = await request.text();
  } catch {
    return json({ error: 'invalid_backup', message: 'This file is not a KeepSafe backup.' }, 400);
  }
  if (text.length > MAX_BACKUP_CHARACTERS) return tooLarge();

  let archive: BackupArchive;
  try {
    archive = await parseBackup(text);
  } catch (error) {
    if (error instanceof BackupFormatError) {
      if (error.code === 'too_large') return tooLarge();
      return json({ error: 'invalid_backup', message: error.message }, 400);
    }
    throw error;
  }

  const store = await storeOf(deps);
  const identity = await checkRestoreIdentity(store, archive);
  if (identity === 'different_safe') return json({ error: 'different_safe', message: 'This backup belongs to a different safe.' }, 409);
  if (identity === 'no_key_record') {
    return json({ error: 'backup_cannot_verify', message: 'This backup has documents but no key record, so they cannot be checked.' }, 422);
  }
  try {
    const summary = await restoreSafeBackup(store, archive);
    const failed = summary.documents.failed + summary.receipts.failed;
    return json({ status: failed === 0 ? 'restored' : 'partly_restored', ...summary }, 200);
  } catch {
    return json({ error: 'restore_failed', message: 'The backup could not be restored. Try again.' }, 500);
  }
}
