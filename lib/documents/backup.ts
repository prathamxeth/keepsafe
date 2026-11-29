// Personal Vault backup on the shared SQL store, so SQLite and Cloudflare D1 run the same statements. The server
// builds and restores a backup without any passphrase: a backup holds ciphertext, the public key record and receipt
// details. A document is already in the safe when the safe holds its duplicate key (`sha256`, the rule uploads use).
// A receipt is already in the safe when it holds the same file (`file_sha256`). An ID from the backup is kept when no
// record uses it, and reassigned when another record does.
import { isCloudflareRuntime } from '@/lib/db/driver';
import type { StoredOriginal } from '@/lib/ingest/storage';
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  type BackupAlert,
  type BackupArchive,
  type BackupContent,
  type BackupDocument,
  type BackupReceipt,
} from '@/lib/security/vaultBackup';
import { fromBase64, toBase64 } from '@/lib/security/vaultCrypto';
import { discardEncryptedBlob, exceedsBlobLimit, readEncryptedBlob, writeEncryptedBlob } from './blob';
import { readStoredEnvelope, saveStoredEnvelope } from './envelope';
import type { SqlStore } from './store';
import { parseReminderDays } from './types';

export interface Tally {
  added: number;
  already_present: number;
  failed: number;
}

export interface RestoreSummary {
  documents: Tally;
  receipts: Tally;
  key_record_restored: boolean;
}

/**
 * `ok`: the backup may be restored into this safe. `different_safe`: its key record belongs to another safe.
 * `no_key_record`: it holds browser-encrypted documents, but no key record that could check them.
 */
export type RestoreIdentity = 'ok' | 'different_safe' | 'no_key_record';

/** A stored document's encrypted file is missing, so a complete backup cannot be made. */
export class BackupStorageError extends Error {
  readonly documentId: number;

  constructor(documentId: number) {
    super(`The encrypted file for document ${documentId} is missing.`);
    this.name = 'BackupStorageError';
    this.documentId = documentId;
  }
}

/** Stored in place of a receipt's original file, which a backup does not carry. */
const METADATA_ONLY_PATH = 'metadata-only';
/** The marker for a document whose ciphertext lives in its own row. The browser upload writes the same marker. */
const PAYLOAD_PATH = 'encrypted-payload';

const INSERT_DOCUMENT = `INSERT INTO personal_documents
  (id, doc_type, title, holder_name, identifier_masked, encrypted_metadata, iv, issued_on, expires_on,
   reminder_days_json, stored_path, sha256, needs_review, created_at, vault_id, country_code,
   holder_profile, encrypted_payload, mime_type, review_reasons, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

const INSERT_RECEIPT = `INSERT INTO receipts
  (id, file_sha256, original_filename, stored_path, mime_type, source, merchant, merchant_key, purchase_date,
   currency, minor_unit_exponent, tax_minor, tip_minor, total_minor, balance_delta_minor, return_window_days,
   return_window_is_estimated, return_deadline, warranty_days, warranty_is_estimated, warranty_expires_on,
   is_recurring, price_hike_detected, price_hike_delta_minor, series_key, extraction_method, confidence,
   needs_review, review_reasons, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

const INSERT_LINE_ITEM = `INSERT INTO line_items (receipt_id, position, description, quantity, amount_minor)
  VALUES (?, ?, ?, ?, ?)`;

const INSERT_ALERT = `INSERT INTO alerts (receipt_id, type, message, delta_minor, related_receipt_id, due_on, resolved_at, created_at, severity)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;

interface DocumentRow {
  id: number;
  vault_id: string;
  country_code: string;
  doc_type: BackupDocument['doc_type'];
  title: string;
  holder_profile: string;
  holder_name: string | null;
  identifier_masked: string | null;
  issued_on: string | null;
  expires_on: string | null;
  reminder_days_json: string;
  mime_type: BackupDocument['mime_type'];
  needs_review: number;
  review_reasons: string;
  sha256: string;
  encrypted_metadata: string;
  iv: string;
  encrypted_payload: unknown;
  stored_path: string;
  created_at: string;
  updated_at: string;
}

interface ReceiptRow {
  id: number;
  file_sha256: string;
  original_filename: string;
  mime_type: string;
  source: BackupReceipt['source'];
  merchant: string | null;
  merchant_key: string | null;
  purchase_date: string | null;
  currency: string | null;
  minor_unit_exponent: number | null;
  tax_minor: number | null;
  tip_minor: number | null;
  total_minor: number | null;
  balance_delta_minor: number;
  return_window_days: number | null;
  return_window_is_estimated: number;
  return_deadline: string | null;
  warranty_days: number | null;
  warranty_is_estimated: number;
  warranty_expires_on: string | null;
  is_recurring: number;
  price_hike_detected: number;
  price_hike_delta_minor: number | null;
  series_key: string | null;
  extraction_method: BackupReceipt['extraction_method'];
  confidence: number;
  needs_review: number;
  review_reasons: string;
  created_at: string;
}

interface LineItemRow {
  receipt_id: number;
  position: number;
  description: string;
  quantity: number;
  amount_minor: number;
}

interface AlertRow {
  receipt_id: number;
  type: BackupAlert['type'];
  message: string;
  delta_minor: number | null;
  related_receipt_id: number | null;
  due_on: string | null;
  resolved_at: string | null;
  severity: BackupAlert['severity'];
  created_at: string;
}

/**
 * Whether the backup can be restored into this safe. A backup whose key record belongs to another safe is refused,
 * and so is a backup of browser-encrypted documents that has no key record to check them against.
 */
export async function checkRestoreIdentity(store: SqlStore, archive: BackupArchive): Promise<RestoreIdentity> {
  const incoming = archive.vault.envelope;
  if (incoming !== null) {
    const stored = await readStoredEnvelope(store);
    return stored !== null && stored.vault_id !== incoming.vault_id ? 'different_safe' : 'ok';
  }
  return archive.documents.some((document) => document.ciphertext_kind === 'payload') ? 'no_key_record' : 'ok';
}

/** The bytes of a BLOB column: a Buffer locally, an ArrayBuffer on D1. */
function bytesOf(value: unknown): Uint8Array | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  throw new TypeError('a stored document payload is not binary data');
}

/** Binds bytes the way each database expects them: a typed array locally, an ArrayBuffer on D1. */
function binaryParam(bytes: Uint8Array): unknown {
  if (!isCloudflareRuntime()) return bytes;
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function parseStringArray(text: string): string[] {
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function groupBy<T>(rows: readonly T[], keyOf: (row: T) => number): Map<number, T[]> {
  const groups = new Map<number, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [row]);
    else group.push(row);
  }
  return groups;
}

const flag = (value: boolean): number => (value ? 1 : 0);

/** Everything in the safe, as backup content. A document whose encrypted file is missing fails the whole backup. */
export async function buildSafeBackup(store: SqlStore, now: Date): Promise<BackupContent> {
  const envelope = await readStoredEnvelope(store);
  const documentRows = await store.all<DocumentRow>(
    `SELECT id, vault_id, country_code, doc_type, title, holder_profile, holder_name, identifier_masked, issued_on,
            expires_on, reminder_days_json, mime_type, needs_review, review_reasons, sha256, encrypted_metadata, iv,
            encrypted_payload, stored_path, created_at, updated_at
       FROM personal_documents ORDER BY id`,
  );
  const documents: BackupDocument[] = [];
  for (const row of documentRows) {
    const inRow = bytesOf(row.encrypted_payload);
    let ciphertext = inRow;
    if (ciphertext === null) {
      ciphertext = await readEncryptedBlob(row.stored_path);
      if (ciphertext === null) throw new BackupStorageError(row.id);
    }
    documents.push({
      id: row.id,
      vault_id: row.vault_id,
      country_code: row.country_code,
      doc_type: row.doc_type,
      title: row.title,
      holder_profile: row.holder_profile,
      holder_name: row.holder_name,
      identifier_masked: row.identifier_masked,
      issued_on: row.issued_on,
      expires_on: row.expires_on,
      reminder_days: parseReminderDays(row.reminder_days_json),
      mime_type: row.mime_type,
      needs_review: row.needs_review === 1,
      review_reasons: parseStringArray(row.review_reasons),
      sha256: row.sha256,
      encrypted_metadata: row.encrypted_metadata,
      iv: row.iv,
      ciphertext_kind: inRow === null ? 'file' : 'payload',
      ciphertext_b64: toBase64(ciphertext),
      created_at: row.created_at,
      updated_at: row.updated_at,
    });
  }

  const receiptRows = await store.all<ReceiptRow>(
    `SELECT id, file_sha256, original_filename, mime_type, source, merchant, merchant_key, purchase_date, currency,
            minor_unit_exponent, tax_minor, tip_minor, total_minor, balance_delta_minor, return_window_days,
            return_window_is_estimated, return_deadline, warranty_days, warranty_is_estimated, warranty_expires_on,
            is_recurring, price_hike_detected, price_hike_delta_minor, series_key, extraction_method, confidence,
            needs_review, review_reasons, created_at
       FROM receipts ORDER BY id`,
  );
  const lineRows = await store.all<LineItemRow>(
    'SELECT receipt_id, position, description, quantity, amount_minor FROM line_items ORDER BY receipt_id, position',
  );
  const alertRows = await store.all<AlertRow>(
    'SELECT receipt_id, type, message, delta_minor, related_receipt_id, due_on, resolved_at, severity, created_at FROM alerts ORDER BY receipt_id, id',
  );
  const linesByReceipt = groupBy(lineRows, (row) => row.receipt_id);
  const alertsByReceipt = groupBy(alertRows, (row) => row.receipt_id);

  const receipts: BackupReceipt[] = receiptRows.map((row) => ({
    id: row.id,
    file_sha256: row.file_sha256,
    original_filename: row.original_filename,
    mime_type: row.mime_type,
    source: row.source,
    merchant: row.merchant,
    merchant_key: row.merchant_key,
    purchase_date: row.purchase_date,
    currency: row.currency,
    minor_unit_exponent: row.minor_unit_exponent,
    tax_minor: row.tax_minor,
    tip_minor: row.tip_minor,
    total_minor: row.total_minor,
    balance_delta_minor: row.balance_delta_minor,
    return_window_days: row.return_window_days,
    return_window_is_estimated: row.return_window_is_estimated === 1,
    return_deadline: row.return_deadline,
    warranty_days: row.warranty_days,
    warranty_is_estimated: row.warranty_is_estimated === 1,
    warranty_expires_on: row.warranty_expires_on,
    is_recurring: row.is_recurring === 1,
    price_hike_detected: row.price_hike_detected === 1,
    price_hike_delta_minor: row.price_hike_delta_minor,
    series_key: row.series_key,
    extraction_method: row.extraction_method,
    confidence: row.confidence,
    needs_review: row.needs_review === 1,
    review_reasons: parseStringArray(row.review_reasons),
    created_at: row.created_at,
    line_items: (linesByReceipt.get(row.id) ?? []).map((line) => ({
      position: line.position,
      description: line.description,
      quantity: line.quantity,
      amount_minor: line.amount_minor,
    })),
    alerts: (alertsByReceipt.get(row.id) ?? []).map((alert) => ({
      type: alert.type,
      message: alert.message,
      delta_minor: alert.delta_minor,
      related_receipt_id: alert.related_receipt_id,
      due_on: alert.due_on,
      resolved_at: alert.resolved_at,
      severity: alert.severity,
      created_at: alert.created_at,
    })),
  }));

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    created_at: now.toISOString(),
    vault: { envelope },
    documents,
    receipts,
  };
}

const emptyTally = (): Tally => ({ added: 0, already_present: 0, failed: 0 });

/**
 * Adds what the safe is missing. Each item is counted once: added, already present, or failed. A failed item leaves
 * nothing half-written, and the other items still restore, so running the restore again completes the set.
 */
export async function restoreSafeBackup(store: SqlStore, archive: BackupArchive): Promise<RestoreSummary> {
  let keyRecordRestored = false;
  if (archive.vault.envelope !== null) {
    keyRecordRestored = (await saveStoredEnvelope(store, archive.vault.envelope)) === 'created';
  }
  const documents = await restoreDocuments(store, archive.documents);
  const receipts = await restoreReceipts(store, archive.receipts);
  return { documents, receipts, key_record_restored: keyRecordRestored };
}

/** The archive's ID when no record uses it, or null so the database assigns a new one. */
async function availableId(store: SqlStore, table: 'personal_documents' | 'receipts', id: number): Promise<number | null> {
  const taken = await store.first<{ id: number }>(`SELECT id FROM ${table} WHERE id = ?`, [id]);
  return taken === null ? id : null;
}

async function restoreDocuments(store: SqlStore, documents: BackupDocument[]): Promise<Tally> {
  const tally = emptyTally();
  for (const document of documents) {
    const present = await store.first<{ id: number }>('SELECT id FROM personal_documents WHERE sha256 = ?', [document.sha256]);
    if (present !== null) {
      tally.already_present += 1;
      continue;
    }
    let written: StoredOriginal | null = null;
    try {
      const ciphertext = fromBase64(document.ciphertext_b64);
      let storedPath = PAYLOAD_PATH;
      let inRow: unknown = null;
      if (document.ciphertext_kind === 'payload') {
        inRow = binaryParam(ciphertext);
      } else {
        if (await exceedsBlobLimit(ciphertext.length)) throw new Error('the encrypted file is too large for this storage');
        written = await writeEncryptedBlob(ciphertext);
        storedPath = written.path;
      }
      await store.run(INSERT_DOCUMENT, [
        await availableId(store, 'personal_documents', document.id),
        document.doc_type,
        document.title,
        document.holder_name,
        document.identifier_masked,
        document.encrypted_metadata,
        document.iv,
        document.issued_on,
        document.expires_on,
        JSON.stringify(document.reminder_days),
        storedPath,
        document.sha256,
        flag(document.needs_review),
        document.created_at,
        document.vault_id,
        document.country_code,
        document.holder_profile,
        inRow,
        document.mime_type,
        JSON.stringify(document.review_reasons),
        document.updated_at,
      ]);
      tally.added += 1;
    } catch {
      if (written !== null) await discardEncryptedBlob(written).catch(() => undefined);
      tally.failed += 1;
    }
  }
  return tally;
}

async function insertReceipt(store: SqlStore, receipt: BackupReceipt): Promise<number> {
  const { lastId } = await store.run(INSERT_RECEIPT, [
    await availableId(store, 'receipts', receipt.id),
    receipt.file_sha256,
    receipt.original_filename,
    METADATA_ONLY_PATH,
    receipt.mime_type,
    receipt.source,
    receipt.merchant,
    receipt.merchant_key,
    receipt.purchase_date,
    receipt.currency,
    receipt.minor_unit_exponent,
    receipt.tax_minor,
    receipt.tip_minor,
    receipt.total_minor,
    receipt.balance_delta_minor,
    receipt.return_window_days,
    flag(receipt.return_window_is_estimated),
    receipt.return_deadline,
    receipt.warranty_days,
    flag(receipt.warranty_is_estimated),
    receipt.warranty_expires_on,
    flag(receipt.is_recurring),
    flag(receipt.price_hike_detected),
    receipt.price_hike_delta_minor,
    receipt.series_key,
    receipt.extraction_method,
    receipt.confidence,
    flag(receipt.needs_review),
    JSON.stringify(receipt.review_reasons),
    receipt.created_at,
  ]);
  try {
    for (const item of receipt.line_items) {
      await store.run(INSERT_LINE_ITEM, [lastId, item.position, item.description, item.quantity, item.amount_minor]);
    }
  } catch (error) {
    await store.run('DELETE FROM receipts WHERE id = ?', [lastId]).catch(() => undefined);
    throw error;
  }
  return lastId;
}

async function restoreReceipts(store: SqlStore, receipts: BackupReceipt[]): Promise<Tally> {
  const tally = emptyTally();
  // Archive receipt ID to local receipt ID, for receipts that are now in the safe (new or already there).
  const localIds = new Map<number, number>();
  const inserted: Array<{ receipt: BackupReceipt; localId: number }> = [];

  for (const receipt of receipts) {
    const present = await store.first<{ id: number }>('SELECT id FROM receipts WHERE file_sha256 = ?', [receipt.file_sha256]);
    if (present !== null) {
      localIds.set(receipt.id, present.id);
      tally.already_present += 1;
      continue;
    }
    try {
      const localId = await insertReceipt(store, receipt);
      localIds.set(receipt.id, localId);
      inserted.push({ receipt, localId });
    } catch {
      tally.failed += 1;
    }
  }

  // Alerts come after every new receipt has its local ID, so an alert can point at another new receipt.
  for (const entry of inserted) {
    try {
      for (const alert of entry.receipt.alerts) {
        const related = alert.related_receipt_id === null ? null : (localIds.get(alert.related_receipt_id) ?? null);
        await store.run(INSERT_ALERT, [
          entry.localId,
          alert.type,
          alert.message,
          alert.delta_minor,
          related,
          alert.due_on,
          alert.resolved_at,
          alert.created_at,
          alert.severity,
        ]);
      }
      tally.added += 1;
    } catch {
      await store.run('DELETE FROM receipts WHERE id = ?', [entry.localId]).catch(() => undefined);
      localIds.delete(entry.receipt.id);
      tally.failed += 1;
    }
  }
  return tally;
}
