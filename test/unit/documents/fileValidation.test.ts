import { describe, expect, it } from 'vitest';
import { MAX_RAW_UPLOAD_BYTES, validateDocumentFile } from '@/lib/documents/fileValidation';

describe('encrypted document file boundary', () => {
  it('accepts only magic-byte identified files', () => {
    expect(validateDocumentFile(new TextEncoder().encode('%PDF-1.7'))).toMatchObject({ ok: true, value: { mimeType: 'application/pdf' } });
    expect(validateDocumentFile(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toMatchObject({ ok: true, value: { mimeType: 'image/png' } });
    expect(validateDocumentFile(Uint8Array.from([0xff, 0xd8, 0xff]))).toMatchObject({ ok: true, value: { mimeType: 'image/jpeg' } });
    expect(validateDocumentFile(new TextEncoder().encode('not a document'))).toEqual({ ok: false, reason: 'unsupported_type' });
  });
  it('enforces the exact raw upload limit before encryption', () => {
    const bytes = new Uint8Array(MAX_RAW_UPLOAD_BYTES + 1); bytes.set(new TextEncoder().encode('%PDF-'));
    expect(validateDocumentFile(bytes)).toEqual({ ok: false, reason: 'file_too_large' });
  });
});
