import { describe, it, expect } from 'vitest';
import { matchDocumentQuery, extractFetchIntent } from '@/lib/documents/quickFetch';
import type { ListedDocument } from '@/components/vaultDocuments';

const mockDocuments: ListedDocument[] = [
  {
    id: 1,
    doc_type: 'pan',
    title: 'My PAN Card',
    holder_name: 'John Doe',
    identifier_masked: 'XXXXX1234X',
    issued_on: '2020-01-15',
    expires_on: null,
    holder_profile: 'Self',
    reminder_days: [90, 30, 7],
    needs_review: false,
    created_at: '2024-01-01',
    mime_type: 'application/pdf',
    payload_kind: 'payload',
    encrypted_metadata: '{}',
    iv: 'base64iv',
  },
  {
    id: 2,
    doc_type: 'aadhaar',
    title: 'Aadhaar Card',
    holder_name: 'John Doe',
    identifier_masked: 'XXXX-XXXX-1234',
    issued_on: '2019-05-20',
    expires_on: null,
    holder_profile: 'Self',
    reminder_days: [90, 30, 7],
    needs_review: false,
    created_at: '2024-01-01',
    mime_type: 'application/pdf',
    payload_kind: 'payload',
    encrypted_metadata: '{}',
    iv: 'base64iv',
  },
  {
    id: 3,
    doc_type: 'passport',
    title: 'India Passport',
    holder_name: 'John Doe',
    identifier_masked: 'A1234567',
    issued_on: '2021-03-10',
    expires_on: '2031-03-10',
    holder_profile: 'Self',
    reminder_days: [180, 90, 30],
    needs_review: false,
    created_at: '2024-01-01',
    mime_type: 'application/pdf',
    payload_kind: 'payload',
    encrypted_metadata: '{}',
    iv: 'base64iv',
  },
  {
    id: 4,
    doc_type: 'driving_license',
    title: 'Driving Licence DL01',
    holder_name: 'John Doe',
    identifier_masked: 'DL-01-2019-123456',
    issued_on: '2019-01-01',
    expires_on: '2029-01-01',
    holder_profile: 'Self',
    reminder_days: [90, 30, 7],
    needs_review: false,
    created_at: '2024-01-01',
    mime_type: 'application/pdf',
    payload_kind: 'payload',
    encrypted_metadata: '{}',
    iv: 'base64iv',
  },
];

describe('matchDocumentQuery', () => {
  it('matches "pan" alias to PAN document', () => {
    const result = matchDocumentQuery('pan', mockDocuments);
    expect(result?.id).toBe(1);
  });

  it('matches "pan card" to PAN document', () => {
    const result = matchDocumentQuery('pan card', mockDocuments);
    expect(result?.id).toBe(1);
  });

  it('matches "permanent account number" to PAN document', () => {
    const result = matchDocumentQuery('permanent account number', mockDocuments);
    expect(result?.id).toBe(1);
  });

  it('matches "aadhaar" to Aadhaar document', () => {
    const result = matchDocumentQuery('aadhaar', mockDocuments);
    expect(result?.id).toBe(2);
  });

  it('matches "aadhar" (typo) to Aadhaar document', () => {
    const result = matchDocumentQuery('aadhar', mockDocuments);
    expect(result?.id).toBe(2);
  });

  it('matches "passport" to passport document', () => {
    const result = matchDocumentQuery('passport', mockDocuments);
    expect(result?.id).toBe(3);
  });

  it('matches "driving licence" to driving license document', () => {
    const result = matchDocumentQuery('driving licence', mockDocuments);
    expect(result?.id).toBe(4);
  });

  it('matches "dl" to driving license document', () => {
    const result = matchDocumentQuery('dl', mockDocuments);
    expect(result?.id).toBe(4);
  });

  it('matches title substring', () => {
    const result = matchDocumentQuery('Driving Licence', mockDocuments);
    expect(result?.id).toBe(4);
  });

  it('returns null for empty query', () => {
    const result = matchDocumentQuery('', mockDocuments);
    expect(result).toBeNull();
  });

  it('returns null for non-matching query', () => {
    const result = matchDocumentQuery('non-existent', mockDocuments);
    expect(result).toBeNull();
  });

  it('returns null for empty documents array', () => {
    const result = matchDocumentQuery('pan', []);
    expect(result).toBeNull();
  });
});

describe('extractFetchIntent', () => {
  it('extracts "fetch my pan card"', () => {
    const result = extractFetchIntent('fetch my pan card');
    expect(result).toBe('pan card');
  });

  it('extracts "show my aadhaar"', () => {
    const result = extractFetchIntent('show my aadhaar');
    expect(result).toBe('aadhaar');
  });

  it('extracts "give me my passport"', () => {
    const result = extractFetchIntent('give me my passport');
    expect(result).toBe('passport');
  });

  it('extracts "get my driving licence"', () => {
    const result = extractFetchIntent('get my driving licence');
    expect(result).toBe('driving licence');
  });

  it('extracts direct "pan" query', () => {
    const result = extractFetchIntent('pan');
    expect(result).toBe('pan');
  });

  it('extracts "my aadhaar" without verb', () => {
    const result = extractFetchIntent('my aadhaar');
    expect(result).toBe('aadhaar');
  });

  it('returns null for non-fetch query', () => {
    const result = extractFetchIntent('When does my warranty expire?');
    expect(result).toBeNull();
  });

  it('returns null for empty string', () => {
    const result = extractFetchIntent('');
    expect(result).toBeNull();
  });

  it('handles case insensitivity', () => {
    const result = extractFetchIntent('FETCH MY PAN CARD');
    expect(result).toBe('pan card');
  });
});