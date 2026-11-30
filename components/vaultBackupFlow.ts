// The Safe backup actions. No request carries the Vault Password. Every check that needs it runs in this browser, against
// the key record the server stores, before a backup is made or a file is sent.
import { apiFetch } from '@/lib/client/apiFetch';
import { envelopeUsesKey, openMetadata, verifyAndUnwrapEnvelope } from '@/lib/security/vaultCrypto';
import { backupFileName, BackupFormatError, countBackup, parseBackup, type BackupArchive } from '@/lib/security/vaultBackup';
import { toPublicEnvelope } from '@/lib/security/vaultEnvelope';
import { ENVELOPE_ENDPOINT, openSafe, type FetchLike } from './vaultSafe';

export type { FetchLike };

export const BACKUP_ENDPOINT = '/api/vault/backup';

const NETWORK_FAILURE = 'Could not reach KeepSafe. Is it still running?';
const DIFFERENT_SAFE = 'This backup belongs to a different safe, so nothing was restored.';
const NO_KEY_RECORD = 'This backup has documents but no key record, so they cannot be checked against your Vault Password. Nothing was restored.';
const NO_SAVED_KEY = 'This safe has documents but no saved key record, so a backup could not be restored later. Nothing was made.';
const OTHER_PASSWORD = 'This backup was made with a different Vault Password, so nothing was restored.';
const SAFE_FILE_NAME = /^[A-Za-z0-9._-]+$/;
const browserFetch: FetchLike = (input, init) => apiFetch(input, init);

export interface RestoreTally {
  added: number;
  already_present: number;
  failed: number;
}

export interface RestoreReport {
  status: 'restored' | 'partly_restored';
  documents: RestoreTally;
  receipts: RestoreTally;
  key_record_restored: boolean;
}

export type DownloadOutcome = { ok: true; fileName: string; text: string; message: string } | { ok: false; message: string };
export type RestoreOutcome = { ok: true; report: RestoreReport; message: string } | { ok: false; message: string };
export type NewSafeOutcome = { ok: true; dek: CryptoKey; report: RestoreReport; message: string } | { ok: false; message: string };

export interface RestoreOptions {
  fetcher?: FetchLike;
  /** Called as the restore moves from one step to the next, so the person sees progress. */
  onStage?: (stage: string) => void;
}

const phrase = (count: number, singular: string, plural: string): string => `${count} ${count === 1 ? singular : plural}`;

function listCounts(documents: number, receipts: number): string {
  const parts: string[] = [];
  if (documents > 0) parts.push(phrase(documents, 'document', 'documents'));
  if (receipts > 0) parts.push(phrase(receipts, 'receipt', 'receipts'));
  return parts.join(' and ');
}

/** A plain-English account of a finished restore: what was added, what was already there, and what failed. */
export function summarizeRestore(report: RestoreReport): string {
  const added = report.documents.added + report.receipts.added;
  const skipped = report.documents.already_present + report.receipts.already_present;
  const failed = report.documents.failed + report.receipts.failed;
  const sentences: string[] = [added === 0 ? 'Nothing new to add.' : `Added ${listCounts(report.documents.added, report.receipts.added)}.`];
  if (skipped > 0) sentences.push(`${phrase(skipped, 'item was', 'items were')} already in your safe and skipped.`);
  if (report.key_record_restored) sentences.push("Your safe's unlock details were restored.");
  if (failed > 0) sentences.push(`${phrase(failed, 'item', 'items')} could not be restored. Run the restore again to retry them.`);
  return sentences.join(' ');
}

/** The plain-English message for a failed request. The codes are the ones lib/api/vaultBackup.ts returns. */
export function describeBackupFailure(status: number, code: string | null, action: 'download' | 'restore'): string {
  if (code === 'different_safe') return DIFFERENT_SAFE;
  if (code === 'backup_cannot_verify' || status === 422) return NO_KEY_RECORD;
  if (code === 'cannot_verify_safe') return NO_SAVED_KEY;
  if (code === 'backup_incomplete') {
    return "Some encrypted files are missing from this device's storage, so a complete backup cannot be made. Your safe was not changed.";
  }
  if (status === 413) return 'This backup is too large to handle in one go.';
  if (status === 400) return 'This file is not a valid KeepSafe backup. Choose the backup file again.';
  if (status === 403) return 'KeepSafe refused the request. Reload the page and try again.';
  return action === 'download' ? 'The backup could not be made. Your safe was not changed.' : 'The backup could not be restored. Try again.';
}

async function failureMessage(response: Response, action: 'download' | 'restore'): Promise<string> {
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
  return describeBackupFailure(response.status, typeof body?.error === 'string' ? body.error : null, action);
}

function fileNameFrom(response: Response): string | null {
  const match = /filename="([^"]+)"/.exec(response.headers.get('content-disposition') ?? '');
  return match !== null && SAFE_FILE_NAME.test(match[1]) ? match[1] : null;
}

/**
 * Downloads the whole safe. The Vault Password is checked here, against the stored key record, before anything is
 * requested. It is never sent: the file holds ciphertext and public key material only.
 */
export async function downloadSafeBackup(passphrase: string, fetcher: FetchLike = browserFetch): Promise<DownloadOutcome> {
  let response: Response;
  let text: string;
  try {
    const safe = await openSafe(passphrase, fetcher);
    if (safe.status === 'wrong') return { ok: false, message: "That Vault Password doesn't open this safe." };
    response = await fetcher(BACKUP_ENDPOINT, { cache: 'no-store' });
    if (!response.ok) return { ok: false, message: await failureMessage(response, 'download') };
    text = await response.text();
  } catch {
    return { ok: false, message: NETWORK_FAILURE };
  }
  try {
    const counts = countBackup(await parseBackup(text));
    return {
      ok: true,
      fileName: fileNameFrom(response) ?? backupFileName(new Date()),
      text,
      message: `Backup ready: ${phrase(counts.documents, 'document', 'documents')} and ${phrase(counts.receipts, 'receipt', 'receipts')}.`,
    };
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof BackupFormatError
          ? 'The backup came back damaged, so it was not saved. Try again.'
          : 'The backup could not be checked on this device, so it was not saved. Try again.',
    };
  }
}

/** Every check that needs the Vault Password, run here. Returns the reason to refuse, or null when the file may be sent. */
async function checkAgainstSafe(archive: BackupArchive, passphrase: string, fetcher: FetchLike): Promise<string | null> {
  const safe = await openSafe(passphrase, fetcher);
  if (safe.status === 'missing') return 'This device has no safe yet. Create one first.';
  if (safe.status === 'wrong') return "That Vault Password doesn't open this safe.";
  const incoming = archive.vault.envelope;
  if (incoming !== null) {
    if (incoming.vault_id !== safe.record.vault_id) return DIFFERENT_SAFE;
    if (!(await envelopeUsesKey(safe.dek, toPublicEnvelope(incoming)))) return DIFFERENT_SAFE;
  } else if (archive.documents.some((document) => document.ciphertext_kind === 'payload')) {
    return NO_KEY_RECORD;
  }
  const newestServerDocument = archive.documents.filter((document) => document.ciphertext_kind === 'file').sort((a, b) => b.id - a.id)[0];
  if (newestServerDocument !== undefined) {
    const opens = await openMetadata({ passphrase, encrypted_metadata: newestServerDocument.encrypted_metadata, iv: newestServerDocument.iv }).then(
      () => true,
      () => false,
    );
    if (!opens) return OTHER_PASSWORD;
  }
  return null;
}

function isRestoreReport(value: unknown): value is RestoreReport {
  if (typeof value !== 'object' || value === null) return false;
  const report = value as Partial<RestoreReport>;
  return typeof report.documents?.added === 'number' && typeof report.receipts?.added === 'number';
}

/** Checks a backup against this safe on this device, then sends it so KeepSafe adds what is missing. */
export async function restoreFromBackup(text: string, passphrase: string, options: RestoreOptions = {}): Promise<RestoreOutcome> {
  const fetcher = options.fetcher ?? browserFetch;
  options.onStage?.('Checking the backup file…');
  let archive: BackupArchive;
  try {
    archive = await parseBackup(text);
  } catch (error) {
    return {
      ok: false,
      message: error instanceof BackupFormatError ? error.message : 'This backup could not be checked on this device. Nothing was restored.',
    };
  }
  try {
    options.onStage?.('Checking it against your safe on this device…');
    const refusal = await checkAgainstSafe(archive, passphrase, fetcher);
    if (refusal !== null) return { ok: false, message: refusal };
    options.onStage?.('Adding what is missing from your safe…');
    const response = await fetcher(BACKUP_ENDPOINT, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: text });
    if (!response.ok) return { ok: false, message: await failureMessage(response, 'restore') };
    const report: unknown = await response.json().catch(() => null);
    if (!isRestoreReport(report)) return { ok: false, message: 'KeepSafe finished, but could not confirm what was added. Check your safe.' };
    return { ok: true, report, message: summarizeRestore(report) };
  } catch {
    return { ok: false, message: NETWORK_FAILURE };
  }
}

/**
 * Restores a backup on a device that has no safe yet. The backup's key record becomes this device's key record, but
 * only after the Vault Password unwraps it here. The documents are then restored by the same checks as any restore.
 */
export async function restoreIntoNewSafe(text: string, passphrase: string, options: RestoreOptions = {}): Promise<NewSafeOutcome> {
  const fetcher = options.fetcher ?? browserFetch;
  let archive: BackupArchive;
  try {
    archive = await parseBackup(text);
  } catch (error) {
    return {
      ok: false,
      message: error instanceof BackupFormatError ? error.message : 'This backup could not be checked on this device. Nothing was restored.',
    };
  }
  const record = archive.vault.envelope;
  if (record === null) return { ok: false, message: 'This backup has no key record, so it cannot open a new safe. Create a new safe instead.' };
  let dek: CryptoKey;
  try {
    dek = await verifyAndUnwrapEnvelope(passphrase, toPublicEnvelope(record));
  } catch {
    return { ok: false, message: "That Vault Password doesn't open this backup." };
  }
  try {
    options.onStage?.('Saving the safe on this device…');
    const saved = await fetcher(ENVELOPE_ENDPOINT, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(record),
    });
    if (saved.status === 409) return { ok: false, message: 'This device already has a safe. Unlock it instead.' };
    if (!saved.ok) return { ok: false, message: 'The safe could not be saved on this device. Try again.' };
  } catch {
    return { ok: false, message: NETWORK_FAILURE };
  }
  const restored = await restoreFromBackup(text, passphrase, { fetcher, onStage: options.onStage });
  if (!restored.ok) return { ok: false, message: restored.message };
  return { ok: true, dek, report: restored.report, message: restored.message };
}
