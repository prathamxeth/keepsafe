import type { DocumentBlobMime, HolderProfile, PersonalDocReviewReason } from './types';
export { DEFAULT_REMINDER_DAYS, validateReminderDays } from './types';
export type { DocumentBlobMime, HolderProfile, PersonalDocReviewReason };

export function normalizeHolderProfile(value: unknown): HolderProfile | null {
  if (value === 'Self' || value === 'Spouse' || value === 'Child' || value === 'Parent') return value;
  if (typeof value === 'string' && /^Custom:[^\s].{0,98}$/.test(value.trim())) return `Custom:${value.trim().slice(7)}`;
  return null;
}
export interface SensitiveDocumentPayload { version: 1; identifier: string | null; identifierValid: boolean | null; dateOfBirth: string | null; address: string | null; notes: string | null; originalFilename: string | null; mrz: unknown | null; bytes: string }
export function serializeSensitivePayload(payload: SensitiveDocumentPayload): Uint8Array { return new TextEncoder().encode(JSON.stringify(payload)); }
export function isSensitivePayload(value: unknown): value is SensitiveDocumentPayload { return typeof value === 'object' && value !== null && (value as { version?: unknown }).version === 1; }
export interface PublicDocumentMetadata { id: number; docType: string; holderProfile: HolderProfile; expiresOn: string | null; reminderDays: number[]; identifierMasked: string; needsReview: boolean; reviewReasons: readonly PersonalDocReviewReason[]; mimeType: DocumentBlobMime }
