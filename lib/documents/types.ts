// Shared document types. Public contracts contain only allow-listed metadata, encrypted bytes, and
// envelope material. Passphrases, KEKs, plaintext DEKs, raw identifiers, and decrypted fields do not
// have a transport type here.
import type { PersonalDocReviewReason, PersonalDocType } from '@/lib/extract/personalDoc';

export type { PersonalDocReviewReason, PersonalDocType };

export type DocumentBlobMime = 'application/pdf' | 'image/png' | 'image/jpeg';
export type HolderProfile = 'Self' | 'Spouse' | 'Child' | 'Parent' | `Custom:${string}`;

export interface PublicVaultEnvelope {
  vaultId: string;
  cryptoVersion: 1;
  kdf: 'PBKDF2-HMAC-SHA256';
  iterations: 600_000;
  saltB64: string;
  wrapIvB64: string;
  wrappedDekB64: string;
  canaryIvB64: string;
  canaryB64: string;
  createdAt: string;
  updatedAt: string;
}

/** Encrypted document bytes and their authenticated encryption IV. */
export interface EncryptedPayload {
  encryptedPayload: Uint8Array;
  iv: Uint8Array;
  mimeType: DocumentBlobMime;
}

/** Alias used by document adapters and route transport code. */
export type EncryptedDocumentPayload = EncryptedPayload;

export interface PersonalDocumentMetadata {
  id: number;
  vaultId: string;
  countryCode: string;
  docType: string;
  holderProfile: HolderProfile;
  holderName: string | null;
  identifierMasked: string;
  issuedOn: string | null;
  expiresOn: string | null;
  reminderDays: number[];
  needsReview: boolean;
  reviewReasons: string[];
  createdAt: string;
  updatedAt: string;
}

/** Input accepted by the shared storage contract. Only encrypted payload bytes cross the boundary. */
export interface EncryptedDocumentInput {
  vaultId: string;
  countryCode: string;
  docType: string;
  holderProfile: HolderProfile;
  holderName: string | null;
  identifierMasked: string;
  encryptedPayload: Uint8Array;
  iv: Uint8Array;
  mimeType: DocumentBlobMime;
  issuedOn: string | null;
  expiresOn: string | null;
  reminderDays: number[];
  needsReview: boolean;
  reviewReasons: string[];
}

export const DOC_TYPE_LABELS: Readonly<Record<PersonalDocType, string>> = {
  aadhaar: 'Aadhaar',
  pan: 'PAN card',
  passport: 'Passport',
  driving_license: 'Driving licence',
  insurance: 'Insurance policy',
  certificate: 'Certificate',
  other: 'Document',
};

export const DEFAULT_REMINDER_DAYS: readonly number[] = [90, 30, 7];
export const MAX_REMINDER_DAYS = 365;
export const MAX_REMINDERS = 8;
/** The Personal Vault locks itself after this long without use. */
export const AUTO_LOCK_MS = 15 * 60 * 1000;

export const REVIEW_LABELS: Readonly<Record<PersonalDocReviewReason, string>> = {
  no_readable_text: 'No text could be read from the file',
  unrecognized_document_type: 'The document type was not recognized',
  missing_holder_name: 'The holder name could not be read',
  missing_identifier: 'The ID number could not be read',
  invalid_identifier: 'The ID number failed its format check',
  conflicting_identifier: 'The document shows more than one ID number',
  missing_expiry: 'No expiry date could be read',
  conflicting_dates: 'The document shows conflicting dates',
  ambiguous_date: 'A date could be day-first or month-first',
  dates_out_of_order: 'The expiry date is before the issue date',
};

/** What a list or calendar may show about a document. Never the ID number, only its masked form. */
export interface PersonalDocumentSummary {
  id: number;
  doc_type: PersonalDocType;
  title: string;
  holder_name: string | null;
  identifier_masked: string | null;
  issued_on: string | null;
  expires_on: string | null;
  holder_profile: import('./types').HolderProfile;
  reminder_days: number[];
  needs_review: boolean;
  created_at: string;
}

/** The decrypted part, returned only after the passphrase has opened the record. */
export interface PersonalDocumentDetails {
  identifier: string | null;
  identifier_valid: boolean | null;
  dob: string | null;
  address: string | null;
  notes: string | null;
  filename: string | null;
  mime: string | null;
  review_reasons: PersonalDocReviewReason[];
}

/** Reads `reminder_days_json`. Anything unusable falls back to the default, never to a guess. */
export function parseReminderDays(json: string | null | undefined): number[] {
  try {
    const raw: unknown = JSON.parse(json ?? '');
    if (!Array.isArray(raw)) return [...DEFAULT_REMINDER_DAYS];
    const days = [...new Set(raw)].filter((n): n is number => Number.isInteger(n) && n >= 0 && n <= MAX_REMINDER_DAYS);
    if (days.length === 0 || days.length !== new Set(raw).size || days.length > MAX_REMINDERS) return [...DEFAULT_REMINDER_DAYS];
    return days.sort((a, b) => b - a);
  } catch {
    return [...DEFAULT_REMINDER_DAYS];
  }
}

/** Validates reminder days from a caller. Returns null when they are not acceptable. */
export function validateReminderDays(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_REMINDERS) return null;
  if (!value.every((n) => Number.isInteger(n) && n >= 0 && n <= MAX_REMINDER_DAYS)) return null;
  const unique = [...new Set(value as number[])];
  return unique.length === value.length ? unique.sort((a, b) => b - a) : null;
}
