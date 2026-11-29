// Format, validation and integrity of a KeepSafe backup file (`.keepsafe.json`).
//
// A backup holds what the vault already keeps: encrypted document envelopes and their ciphertext, the public key
// record of the safe (salt, wrapped key and canary, never a passphrase), and receipt details. It has no field for a
// Vault Password or an API key. The module is isomorphic (Web Crypto only, no Node imports), so a browser checks a
// chosen file with the same rules the server applies.

import { z } from 'zod';
import { parseDateOnly } from '@/lib/deadlines';
import { normalizeHolderProfile } from '@/lib/documents/domain';
import { PERSONAL_DOC_TYPES } from '@/lib/extract/personalDoc';
import { AES_GCM_IV_BYTES, AES_GCM_TAG_BYTES, fromBase64 } from '@/lib/security/vaultCrypto';
import { vaultEnvelopeRecordSchema as envelopeSchema } from '@/lib/security/vaultEnvelope';

export const BACKUP_FORMAT = 'keepsafe-backup' as const;
export const BACKUP_VERSION = 1 as const;
export const BACKUP_FILE_SUFFIX = '.keepsafe.json';
/** Largest backup accepted, counted in characters of its JSON text (256 MB). */
export const MAX_BACKUP_CHARACTERS = 256 * 1024 * 1024;

const MAX_RECORDS = 20_000;
const MAX_LINE_ITEMS = 500;
const MAX_ALERTS = 20;
const MAX_METADATA_CHARACTERS = 65_536;
/** The shortest legal ciphertext: a 12-byte IV and a 16-byte authentication tag. */
const MIN_CIPHERTEXT_BYTES = AES_GCM_IV_BYTES + AES_GCM_TAG_BYTES;

function decodesTo(value: string, byteLength: number): boolean {
  try {
    return fromBase64(value).length === byteLength;
  } catch {
    return false;
  }
}

function decodesToAtLeast(value: string, byteLength: number): boolean {
  try {
    return fromBase64(value).length >= byteLength;
  } catch {
    return false;
  }
}

function isJsonObject(text: string): boolean {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}

const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => parseDateOnly(value) !== null, 'not a real calendar date');
const timestamp = z.string().min(1).max(64);
const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);
const recordId = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const signedMinor = z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);
const minorAmount = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const base64Iv = z.string().refine((value) => decodesTo(value, AES_GCM_IV_BYTES), 'not a 12-byte IV');
const base64Ciphertext = z
  .string()
  .refine((value) => decodesToAtLeast(value, MIN_CIPHERTEXT_BYTES), 'not ciphertext');

/**
 * One personal document. `encrypted_metadata` and `iv` are copied as stored. `ciphertext_kind` says where the
 * encrypted file lives: "payload" for bytes kept in the row (browser-encrypted), "file" for an encrypted file in
 * storage (server-encrypted, before browser encryption).
 */
const documentSchema = z.strictObject({
  id: recordId,
  vault_id: z.string().min(1).max(128),
  country_code: z.string().regex(/^[A-Z]{2}$/),
  doc_type: z.enum(PERSONAL_DOC_TYPES),
  title: z.string().min(1).max(200),
  holder_profile: z.string().refine((value) => normalizeHolderProfile(value) === value, 'not a holder profile'),
  holder_name: z.string().min(1).max(200).nullable(),
  identifier_masked: z
    .string()
    .max(40)
    .refine((value) => !/[0-9]{5}/.test(value), 'contains a full number')
    .nullable(),
  issued_on: dateOnly.nullable(),
  expires_on: dateOnly.nullable(),
  reminder_days: z.array(z.number().int().min(0).max(365)).max(8),
  mime_type: z.enum(['application/pdf', 'image/png', 'image/jpeg']),
  needs_review: z.boolean(),
  review_reasons: z.array(z.string().min(1).max(200)).max(20),
  /** The vault's own duplicate key, as stored. A document with the same key is never imported twice. */
  sha256: sha256Hex,
  encrypted_metadata: z
    .string()
    .min(2)
    .max(MAX_METADATA_CHARACTERS)
    .refine(isJsonObject, 'not a metadata envelope'),
  iv: base64Iv,
  ciphertext_kind: z.enum(['payload', 'file']),
  ciphertext_b64: base64Ciphertext,
  created_at: timestamp,
  updated_at: timestamp,
});

const lineItemSchema = z.strictObject({
  position: z.number().int().min(0).max(100_000),
  description: z
    .string()
    .max(2000)
    .refine((value) => value.trim().length > 0, 'empty description'),
  quantity: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  amount_minor: signedMinor,
});

const alertSchema = z.strictObject({
  type: z.enum(['price_hike', 'return_window', 'warranty_expiry', 'needs_review']),
  message: z.string().min(1).max(2000),
  delta_minor: signedMinor.nullable(),
  related_receipt_id: recordId.nullable(),
  due_on: dateOnly.nullable(),
  resolved_at: timestamp.nullable(),
  severity: z.enum(['info', 'warning', 'critical']),
  created_at: timestamp,
});

/**
 * One receipt's metadata, with its line items and alerts. The original receipt file and the server path it was
 * stored under are not part of a backup.
 */
const receiptSchema = z.strictObject({
  id: recordId,
  file_sha256: sha256Hex,
  original_filename: z.string().min(1).max(1000),
  mime_type: z.string().min(1).max(200),
  source: z.enum(['watcher', 'upload', 'email', 'seed']),
  merchant: z.string().min(1).max(2000).nullable(),
  merchant_key: z.string().max(2000).nullable(),
  purchase_date: dateOnly.nullable(),
  currency: z.string().regex(/^[A-Z]{3}$/).nullable(),
  minor_unit_exponent: z.number().int().min(0).max(4).nullable(),
  tax_minor: minorAmount.nullable(),
  tip_minor: minorAmount.nullable(),
  total_minor: minorAmount.nullable(),
  balance_delta_minor: signedMinor,
  return_window_days: z.number().int().min(1).max(100_000).nullable(),
  return_window_is_estimated: z.boolean(),
  return_deadline: dateOnly.nullable(),
  warranty_days: z.number().int().min(1).max(100_000).nullable(),
  warranty_is_estimated: z.boolean(),
  warranty_expires_on: dateOnly.nullable(),
  is_recurring: z.boolean(),
  price_hike_detected: z.boolean(),
  price_hike_delta_minor: signedMinor.nullable(),
  series_key: z.string().max(2000).nullable(),
  extraction_method: z.enum(['deterministic', 'ocr', 'vision']),
  confidence: z.number().int().min(0).max(100),
  needs_review: z.boolean(),
  review_reasons: z.array(z.string().min(1).max(200)).max(20),
  created_at: timestamp,
  line_items: z.array(lineItemSchema).max(MAX_LINE_ITEMS),
  alerts: z.array(alertSchema).max(MAX_ALERTS),
});

const contentShape = {
  format: z.literal(BACKUP_FORMAT),
  version: z.literal(BACKUP_VERSION),
  created_at: timestamp,
  vault: z.strictObject({ envelope: envelopeSchema.nullable() }),
  documents: z.array(documentSchema).max(MAX_RECORDS),
  receipts: z.array(receiptSchema).max(MAX_RECORDS),
};

const archiveSchema = z
  .strictObject({
    ...contentShape,
    integrity: z.strictObject({ algorithm: z.literal('SHA-256'), digest: sha256Hex }),
  })
  .superRefine((archive, ctx) => {
    const unique = (values: readonly unknown[]): boolean => new Set(values).size === values.length;
    const fail = (message: string): void => ctx.addIssue({ code: 'custom', message });
    if (!unique(archive.documents.map((document) => document.id))) fail('two documents share an ID');
    if (!unique(archive.documents.map((document) => document.sha256))) fail('two documents are the same file');
    if (!unique(archive.receipts.map((receipt) => receipt.id))) fail('two receipts share an ID');
    if (!unique(archive.receipts.map((receipt) => receipt.file_sha256))) fail('two receipts are the same file');
    const receiptIds = new Set(archive.receipts.map((receipt) => receipt.id));
    for (const receipt of archive.receipts) {
      if (!unique(receipt.line_items.map((item) => item.position))) fail('a receipt repeats a line position');
      if (!unique(receipt.alerts.map((alert) => alert.type))) fail('a receipt repeats an alert type');
      if (receipt.alerts.some((alert) => alert.related_receipt_id !== null && !receiptIds.has(alert.related_receipt_id))) {
        fail('an alert points at a receipt that is not in the backup');
      }
    }
  });

export type BackupEnvelope = z.infer<typeof envelopeSchema>;
export type BackupDocument = z.infer<typeof documentSchema>;
export type BackupLineItem = z.infer<typeof lineItemSchema>;
export type BackupAlert = z.infer<typeof alertSchema>;
export type BackupReceipt = z.infer<typeof receiptSchema>;
export type BackupArchive = z.infer<typeof archiveSchema>;
export type BackupContent = Omit<BackupArchive, 'integrity'>;

export type BackupProblem = 'not_backup' | 'unsupported_version' | 'damaged' | 'too_large';

const PROBLEM_MESSAGES: Readonly<Record<BackupProblem, string>> = {
  not_backup: 'This file is not a KeepSafe backup.',
  unsupported_version: 'This backup was made by a different version of KeepSafe, so it cannot be restored here.',
  damaged: 'This backup is damaged or was changed after it was made, so nothing was restored.',
  too_large: 'This backup is too large to handle in one go.',
};

/** A backup that cannot be used. `message` is plain English. `detail` is for server logs only. */
export class BackupFormatError extends Error {
  readonly code: BackupProblem;
  readonly detail: string;

  constructor(code: BackupProblem, detail = '') {
    super(PROBLEM_MESSAGES[code]);
    this.name = 'BackupFormatError';
    this.code = code;
    this.detail = detail;
  }
}

/** JSON with object keys in sorted order, so one content always produces the same bytes. */
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('backup numbers must be finite');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const members = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
    return `{${members.join(',')}}`;
  }
  throw new TypeError(`backup content holds a ${typeof value} value`);
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** SHA-256 of the canonical JSON of the content. The integrity block itself is not included. */
export async function contentDigest(content: BackupContent): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson(content)));
  return toHex(new Uint8Array(digest));
}

/** The text of a backup file: the content with its integrity digest. */
export async function sealBackup(content: BackupContent): Promise<string> {
  const archive = { ...content, integrity: { algorithm: 'SHA-256' as const, digest: await contentDigest(content) } };
  return JSON.stringify(archive, null, 2);
}

/**
 * Returns a backup when its structure, relationships and digest are all sound. Any other file, a different version,
 * or any change after the digest was written throws a BackupFormatError.
 */
export async function parseBackup(text: string, options: { maxCharacters?: number } = {}): Promise<BackupArchive> {
  if (text.length > (options.maxCharacters ?? MAX_BACKUP_CHARACTERS)) throw new BackupFormatError('too_large');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new BackupFormatError('not_backup', 'the file is not JSON');
  }
  if (!isRecord(raw) || raw.format !== BACKUP_FORMAT) throw new BackupFormatError('not_backup', 'no KeepSafe format marker');
  if (raw.version !== BACKUP_VERSION) throw new BackupFormatError('unsupported_version', `version ${String(raw.version)}`);
  const result = archiveSchema.safeParse(raw);
  if (!result.success) {
    const issue = result.error.issues[0];
    const where = issue === undefined ? '' : issue.path.map(String).join('.');
    throw new BackupFormatError('damaged', `${where}: ${issue?.message ?? 'invalid'}`);
  }
  const { integrity, ...content } = result.data;
  if ((await contentDigest(content)) !== integrity.digest) throw new BackupFormatError('damaged', 'digest mismatch');
  return result.data;
}

export function countBackup(content: Pick<BackupContent, 'documents' | 'receipts'>): { documents: number; receipts: number } {
  return { documents: content.documents.length, receipts: content.receipts.length };
}

/** The name a backup is saved under, for example keepsafe-backup-2026-03-14.keepsafe.json. */
export function backupFileName(now: Date): string {
  return `keepsafe-backup-${now.toISOString().slice(0, 10)}${BACKUP_FILE_SUFFIX}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
