import type { DocumentBlobMime } from './types';

export const MAX_RAW_UPLOAD_BYTES = 1_468_006;
export const ENCRYPTED_PAYLOAD_OVERHEAD_BYTES = 12 + 16;
export const MAX_ENCRYPTED_PAYLOAD_BYTES = MAX_RAW_UPLOAD_BYTES + ENCRYPTED_PAYLOAD_OVERHEAD_BYTES;
export type FileValidationFailure = 'empty_file' | 'file_too_large' | 'unsupported_type';
export interface ValidatedDocumentFile { mimeType: DocumentBlobMime; extension: 'pdf' | 'png' | 'jpeg' }
export type FileValidation = { ok: true; value: ValidatedDocumentFile } | { ok: false; reason: FileValidationFailure };

export function validateDocumentFile(bytes: Uint8Array): FileValidation {
  if (bytes.length === 0) return { ok: false, reason: 'empty_file' };
  if (bytes.length > MAX_RAW_UPLOAD_BYTES) return { ok: false, reason: 'file_too_large' };
  if (bytes.length >= 5 && new TextDecoder().decode(bytes.slice(0, 5)) === '%PDF-') return { ok: true, value: { mimeType: 'application/pdf', extension: 'pdf' } };
  if (bytes.length >= 8 && bytes.slice(0, 8).every((v, i) => v === [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a][i])) return { ok: true, value: { mimeType: 'image/png', extension: 'png' } };
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { ok: true, value: { mimeType: 'image/jpeg', extension: 'jpeg' } };
  return { ok: false, reason: 'unsupported_type' };
}

export function encryptedPayloadFits(rawBytes: number): boolean { return Number.isInteger(rawBytes) && rawBytes >= 0 && rawBytes <= MAX_RAW_UPLOAD_BYTES && rawBytes + ENCRYPTED_PAYLOAD_OVERHEAD_BYTES <= MAX_ENCRYPTED_PAYLOAD_BYTES; }
