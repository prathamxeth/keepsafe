// Personal Document Vault operations. Runs on any SqlStore, so local SQLite and Cloudflare D1 share
// one implementation. The passphrase is an argument to each call and is never stored or logged.
//
// What is encrypted: the full ID number, date of birth, address, notes, the original file name and
// type, and the file itself. What stays readable: the type, a title, the holder's name, the masked
// identifier (last four only), the issue and expiry dates and the reminder schedule, because the
// list and the calendar need them. The SHA-256 of the plain file is kept for duplicate detection.
import { parseDateOnly } from '@/lib/deadlines';
import { parseMrz } from '@/lib/extract/mrz';
import { extractPersonalDoc, PERSONAL_DOC_TYPES, type PersonalDocExtraction } from '@/lib/extract/personalDoc';
import { isAcceptablePassphrase, openFile, openMetadata, sealDocument, VaultDecryptError } from '@/lib/security/vaultCrypto';
import { discardEncryptedBlob, exceedsBlobLimit, readEncryptedBlob, sha256Hex, writeEncryptedBlob } from './blob';
import type { SqlStore } from './store';
import { MAX_RAW_UPLOAD_BYTES, validateDocumentFile } from './fileValidation';
import {
  DEFAULT_REMINDER_DAYS,
  DOC_TYPE_LABELS,
  parseReminderDays,
  type PersonalDocReviewReason,
  type PersonalDocType,
  type PersonalDocumentDetails,
  type PersonalDocumentSummary,
} from './types';

const SUMMARY_COLUMNS =
  'id, doc_type, title, holder_name, holder_profile, identifier_masked, issued_on, expires_on, reminder_days_json, needs_review, created_at';

interface RawSummary {
  id: number;
  doc_type: PersonalDocType;
  title: string;
  holder_name: string | null;
  holder_profile: import('./types').HolderProfile;
  identifier_masked: string | null;
  issued_on: string | null;
  expires_on: string | null;
  reminder_days_json: string;
  needs_review: number;
  created_at: string;
}

function summary(row: RawSummary): PersonalDocumentSummary {
  const { reminder_days_json, needs_review, ...rest } = row;
  return { ...rest, reminder_days: parseReminderDays(reminder_days_json), needs_review: needs_review === 1 };
}

export async function listDocuments(store: SqlStore, holder?: string): Promise<PersonalDocumentSummary[]> {
  return (await store.all<RawSummary>(`SELECT ${SUMMARY_COLUMNS} FROM personal_documents WHERE (? IS NULL OR holder_profile = ?) ORDER BY id DESC`, [holder ?? null, holder ?? null])).map(summary);
}

/** A document's summary plus the encrypted envelope fields a browser needs to decrypt it. No key material is selected. */
export interface DocumentEnvelopeRecord extends PersonalDocumentSummary {
  mime_type: string;
  /** "payload": the ciphertext is stored with the row. "file": it is an encrypted file in storage. */
  payload_kind: 'payload' | 'file';
  /** The server-encrypted metadata envelope (JSON), or "{}" for a browser-encrypted document. */
  encrypted_metadata: string;
  /** The IV that pairs with `encrypted_metadata`, or with the stored payload of a browser-encrypted document. */
  iv: string;
}

interface RawEnvelopeRecord extends RawSummary {
  mime_type: string;
  payload_kind: 'payload' | 'file';
  encrypted_metadata: string;
  iv: string;
}

export async function listDocumentEnvelopes(store: SqlStore, holder?: string): Promise<DocumentEnvelopeRecord[]> {
  const rows = await store.all<RawEnvelopeRecord>(
    `SELECT id, doc_type, title, holder_name, holder_profile, identifier_masked, issued_on, expires_on, reminder_days_json,
            needs_review, created_at, mime_type, encrypted_metadata, iv,
            CASE WHEN encrypted_payload IS NULL THEN 'file' ELSE 'payload' END AS payload_kind
       FROM personal_documents WHERE (? IS NULL OR holder_profile = ?) ORDER BY id DESC`,
    [holder ?? null, holder ?? null],
  );
  return rows.map((row) => {
    const { mime_type, payload_kind, encrypted_metadata, iv, ...summaryRow } = row;
    return { ...summary(summaryRow), mime_type, payload_kind, encrypted_metadata, iv };
  });
}

export async function getDocumentSummary(store: SqlStore, id: number): Promise<PersonalDocumentSummary | null> {
  if (!Number.isSafeInteger(id) || id < 1) return null;
  const row = await store.first<RawSummary>(`SELECT ${SUMMARY_COLUMNS} FROM personal_documents WHERE id = ?`, [id]);
  return row === null ? null : summary(row);
}

/** True once any document exists, which means a passphrase has been set. */
export async function isVaultInitialized(store: SqlStore): Promise<boolean> {
  return (await store.first<{ ok: number }>('SELECT 1 AS ok FROM personal_documents LIMIT 1')) !== null;
}

export type PassphraseCheck = 'ok' | 'wrong' | 'empty' | 'invalid';

/**
 * Checks a passphrase by opening the newest record. An empty vault has no passphrase yet, so any
 * acceptable one is `empty`: the first document creates it.
 */
export async function checkVaultPassphrase(store: SqlStore, passphrase: unknown): Promise<PassphraseCheck> {
  if (!isAcceptablePassphrase(passphrase)) return 'invalid';
  const row = await store.first<{ encrypted_metadata: string; iv: string }>(
    'SELECT encrypted_metadata, iv FROM personal_documents ORDER BY id DESC LIMIT 1',
  );
  if (row === null) return 'empty';
  try {
    await openMetadata({ passphrase, encrypted_metadata: row.encrypted_metadata, iv: row.iv });
    return 'ok';
  } catch (e) {
    if (e instanceof VaultDecryptError) return 'wrong';
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------------------------

export interface DocumentOverrides {
  doc_type?: PersonalDocType;
  title?: string;
  holder_name?: string;
  issued_on?: string;
  expires_on?: string;
  reminder_days?: number[];
  notes?: string;
}

export type CreateFailure =
  | 'invalid_passphrase'
  | 'wrong_passphrase'
  | 'empty_file'
  | 'file_too_large'
  | 'unsupported_type'
  | 'invalid_doc_type'
  | 'invalid_date'
  | 'expires_before_issue'
  | 'invalid_title'
  | 'invalid_holder_name'
  | 'invalid_notes'
  | 'title_contains_identifier';

export type CreateResult =
  | { status: 'created' | 'needs_review'; id: number; review_reasons: PersonalDocReviewReason[] }
  | { status: 'duplicate'; id: number }
  | { status: 'rejected'; reason: CreateFailure };

export interface CreateInput {
  bytes: Uint8Array;
  filename: string;
  passphrase: string;
  /** Text already read from the file (text layer or OCR). Empty or null when none was readable. */
  text: string | null;
  overrides?: DocumentOverrides;
}

const reject = (reason: CreateFailure): CreateResult => ({ status: 'rejected', reason });
const alnum = (s: string): string => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** A value the user typed for a plaintext column must not carry the full ID number. */
function carriesIdentifier(value: string, identifier: string | null): boolean {
  return identifier !== null && alnum(identifier).length >= 5 && alnum(value).includes(alnum(identifier));
}

const DATE_REASONS: readonly PersonalDocReviewReason[] = ['missing_expiry', 'conflicting_dates', 'ambiguous_date', 'dates_out_of_order'];

export async function createDocument(store: SqlStore, input: CreateInput): Promise<CreateResult> {
  const { bytes, passphrase } = input;
  const overrides = input.overrides ?? {};
  if (!isAcceptablePassphrase(passphrase)) return reject('invalid_passphrase');
  if (bytes.length === 0) return reject('empty_file');
  if (bytes.length > MAX_RAW_UPLOAD_BYTES) return reject('file_too_large');
  const validatedFile = validateDocumentFile(bytes);
  if (!validatedFile.ok) return reject(validatedFile.reason);
  const fileType = validatedFile.value.extension;
  const fileMime = validatedFile.value.mimeType;
  if (overrides.doc_type !== undefined && !PERSONAL_DOC_TYPES.includes(overrides.doc_type)) return reject('invalid_doc_type');

  for (const d of [overrides.issued_on, overrides.expires_on]) if (d !== undefined && parseDateOnly(d) === null) return reject('invalid_date');
  if (overrides.issued_on !== undefined && overrides.expires_on !== undefined && overrides.expires_on < overrides.issued_on) return reject('expires_before_issue');
  const title = overrides.title?.trim();
  if (title !== undefined && (title.length < 1 || title.length > 200)) return reject('invalid_title');
  const holderOverride = overrides.holder_name?.trim();
  if (holderOverride !== undefined && (holderOverride.length < 1 || holderOverride.length > 200)) return reject('invalid_holder_name');
  if (overrides.notes !== undefined && overrides.notes.length > 2000) return reject('invalid_notes');

  // The passphrase must open what is already stored, so one vault never mixes two passphrases.
  if ((await checkVaultPassphrase(store, passphrase)) === 'wrong') return reject('wrong_passphrase');

  const sha = await sha256Hex(bytes);
  const existing = await store.first<{ id: number }>('SELECT id FROM personal_documents WHERE sha256 = ?', [sha]);
  if (existing !== null) return { status: 'duplicate', id: existing.id };

  const read: PersonalDocExtraction = extractPersonalDoc(input.text ?? '', overrides.doc_type === undefined ? {} : { docType: overrides.doc_type });
  const docType = overrides.doc_type ?? read.doc_type;
  const holder = holderOverride ?? read.holder_name;
  const issued = overrides.issued_on ?? read.issued_on;
  const expires = overrides.expires_on ?? read.expires_on;

  const defaultTitle = holder !== null && !carriesIdentifier(holder, read.identifier) ? `${DOC_TYPE_LABELS[docType]} - ${holder}` : DOC_TYPE_LABELS[docType];
  const finalTitle = title ?? defaultTitle;
  if (carriesIdentifier(finalTitle, read.identifier)) return reject('title_contains_identifier');
  if (holder !== null && carriesIdentifier(holder, read.identifier)) return reject('invalid_holder_name');

  // A person who typed a value has checked it, so the reasons that value answers are dropped.
  let reasons: PersonalDocReviewReason[] = [...read.review_reasons];
  if (overrides.doc_type !== undefined) reasons = reasons.filter((r) => r !== 'unrecognized_document_type');
  if (holderOverride !== undefined) reasons = reasons.filter((r) => r !== 'missing_holder_name');
  if (overrides.expires_on !== undefined) reasons = reasons.filter((r) => !DATE_REASONS.includes(r));
  const needsReview = reasons.length > 0;

  const mrz = input.text === null ? null : parseMrz(input.text, { referenceDate: overrides.issued_on ?? new Date().toISOString().slice(0, 10) });
  const metadata = {
    schema: 1,
    identifier: read.identifier,
    identifier_valid: read.identifier_valid,
    dob: read.dob,
    address: read.address,
    notes: overrides.notes?.trim() || null,
    filename: input.filename.slice(0, 255),
    mime: fileMime,
    review_reasons: reasons,
  };
  const sealed = await sealDocument({ passphrase, metadata, file: bytes });
  const cipher = sealed.file as Uint8Array;
  if (await exceedsBlobLimit(cipher.length)) return reject('file_too_large');

  const stored = await writeEncryptedBlob(cipher);
  try {
    const { lastId } = await store.run(
      `INSERT INTO personal_documents
         (doc_type, title, holder_name, identifier_masked, encrypted_metadata, iv, issued_on, expires_on,
          reminder_days_json, stored_path, sha256, needs_review)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        docType,
        finalTitle,
        holder,
        read.identifier_masked,
        sealed.encrypted_metadata,
        sealed.iv,
        issued,
        expires,
        JSON.stringify(overrides.reminder_days ?? DEFAULT_REMINDER_DAYS),
        stored.path,
        sha,
        needsReview ? 1 : 0,
      ],
    );
    return { status: needsReview ? 'needs_review' : 'created', id: lastId, review_reasons: reasons };
  } catch (error) {
    await discardEncryptedBlob(stored).catch(() => undefined);
    // Two uploads of the same file at once: the second one loses the UNIQUE race and is a duplicate.
    const raced = await store.first<{ id: number }>('SELECT id FROM personal_documents WHERE sha256 = ?', [sha]);
    if (raced !== null) return { status: 'duplicate', id: raced.id };
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------
// Reveal and download
// ---------------------------------------------------------------------------------------------

export type RevealResult =
  | { status: 'ok'; document: PersonalDocumentSummary; details: PersonalDocumentDetails }
  | { status: 'not_found' | 'wrong_passphrase' | 'invalid_passphrase' };

interface RawMetadata {
  identifier?: string | null;
  identifier_valid?: boolean | null;
  dob?: string | null;
  address?: string | null;
  notes?: string | null;
  filename?: string | null;
  mime?: string | null;
  review_reasons?: PersonalDocReviewReason[];
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

export async function revealDocument(store: SqlStore, id: number, passphrase: unknown): Promise<RevealResult> {
  if (!isAcceptablePassphrase(passphrase)) return { status: 'invalid_passphrase' };
  const document = await getDocumentSummary(store, id);
  if (document === null) return { status: 'not_found' };
  const row = await store.first<{ encrypted_metadata: string; iv: string }>('SELECT encrypted_metadata, iv FROM personal_documents WHERE id = ?', [id]);
  if (row === null) return { status: 'not_found' };
  let m: RawMetadata;
  try {
    m = await openMetadata<RawMetadata>({ passphrase, encrypted_metadata: row.encrypted_metadata, iv: row.iv });
  } catch (e) {
    if (e instanceof VaultDecryptError) return { status: 'wrong_passphrase' };
    throw e;
  }
  return {
    status: 'ok',
    document,
    details: {
      identifier: str(m.identifier),
      identifier_valid: typeof m.identifier_valid === 'boolean' ? m.identifier_valid : null,
      dob: str(m.dob),
      address: str(m.address),
      notes: str(m.notes),
      filename: str(m.filename),
      mime: str(m.mime),
      review_reasons: Array.isArray(m.review_reasons) ? m.review_reasons : [],
    },
  };
}

export type FileResult =
  | { status: 'ok'; bytes: Uint8Array; mime: string; filename: string }
  | { status: 'not_found' | 'wrong_passphrase' | 'invalid_passphrase' | 'file_missing' };

const SAFE_MIME = new Set(['application/pdf', 'image/png', 'image/jpeg']);

export async function readDocumentFile(store: SqlStore, id: number, passphrase: unknown): Promise<FileResult> {
  const revealed = await revealDocument(store, id, passphrase);
  if (revealed.status !== 'ok') return { status: revealed.status };
  const row = await store.first<{ stored_path: string; encrypted_metadata: string }>('SELECT stored_path, encrypted_metadata FROM personal_documents WHERE id = ?', [id]);
  if (row === null) return { status: 'not_found' };
  const blob = await readEncryptedBlob(row.stored_path);
  if (blob === null) return { status: 'file_missing' };
  try {
    const bytes = await openFile({ passphrase: passphrase as string, encrypted_metadata: row.encrypted_metadata, file: blob });
    const mime = revealed.details.mime !== null && SAFE_MIME.has(revealed.details.mime) ? revealed.details.mime : 'application/octet-stream';
    return { status: 'ok', bytes, mime, filename: revealed.details.filename ?? `document-${id}` };
  } catch (e) {
    if (e instanceof VaultDecryptError) return { status: 'wrong_passphrase' };
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------
// Expiry queries (calendar and ask)
// ---------------------------------------------------------------------------------------------

export interface ExpiryRow {
  id: number;
  doc_type: PersonalDocType;
  identifier_masked: string | null;
  expires_on: string | null;
  reminder_days: number[];
  holder_profile: import('./types').HolderProfile;
  needs_review: boolean;
  created_at: string;
}
type RawExpiry = Omit<ExpiryRow, 'reminder_days' | 'needs_review'> & { reminder_days_json: string; needs_review: number };
const expiry = (r: RawExpiry): ExpiryRow => ({
  id: r.id, doc_type: r.doc_type, identifier_masked: r.identifier_masked, expires_on: r.expires_on,
  reminder_days: parseReminderDays(r.reminder_days_json), holder_profile: r.holder_profile,
  needs_review: r.needs_review === 1, created_at: r.created_at,
});
const EXPIRY_COLUMNS = 'id, doc_type, identifier_masked, expires_on, reminder_days_json, holder_profile, needs_review, created_at';

/** Documents expiring on or after `from`, soonest first. Free-text columns are not selected. */
export async function listUpcomingExpiries(store: SqlStore, from: string, limit = 1000, holder?: string): Promise<ExpiryRow[]> {
  if (parseDateOnly(from) === null) throw new RangeError(`from must be a real YYYY-MM-DD date, got ${from}`);
  const rows = await store.all<RawExpiry>(
    `SELECT ${EXPIRY_COLUMNS} FROM personal_documents WHERE expires_on IS NOT NULL AND expires_on >= ? AND (? IS NULL OR holder_profile = ?) ORDER BY expires_on, id LIMIT ?`,
    [from, holder ?? null, holder ?? null, limit],
  );
  return rows.map(expiry);
}

/** Every document, newest first, with only the columns an answer may use. */
export async function listForAnswers(store: SqlStore): Promise<ExpiryRow[]> {
  return (await store.all<RawExpiry>(`SELECT ${EXPIRY_COLUMNS} FROM personal_documents ORDER BY id`)).map(expiry);
}
