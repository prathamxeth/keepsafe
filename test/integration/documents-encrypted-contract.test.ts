import { describe, expect, it, vi } from 'vitest';
import { handleCreateEncryptedDocument } from '@/lib/api/documents';
import type { SqlStore } from '@/lib/documents/store';

function store(): SqlStore & { rows: Record<string, unknown>[] } {
  const rows: Record<string, unknown>[] = [];
  return { rows, async all() { return rows as never[] }, async first<T>() { return null as T | null }, async run(_sql, params = []) { rows.push({ params }); return { lastId: rows.length } } };
}
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

describe('encrypted document API contract', () => {
  it('persists ciphertext and public metadata without accepting raw identifiers', async () => {
    const db = store(); const body = { vault_id: 'household', country_code: 'IN', doc_type: 'passport', holder_profile: 'Self', holder_name: 'Asha', identifier_masked: 'XXXX1234', encrypted_payload: b64(new Uint8Array(28)), iv: b64(new Uint8Array(12)), mime_type: 'application/pdf', issued_on: null, expires_on: '2030-01-01', reminder_days: [90, 30, 7], needs_review: false, review_reasons: [] };
    const response = await handleCreateEncryptedDocument(new Request('http://localhost/api/documents', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), { store: db });
    expect(response.status).toBe(201); expect(db.rows).toHaveLength(1); expect(JSON.stringify(db.rows)).not.toContain('raw');
  });
  const bodyWith = (encrypted_payload: string) => ({ vault_id: 'household', country_code: 'IN', doc_type: 'passport', holder_profile: 'Self', holder_name: 'Asha', identifier_masked: 'XXXX1234', encrypted_payload, iv: b64(new Uint8Array(12)), mime_type: 'application/pdf', issued_on: null, expires_on: '2030-01-01', reminder_days: [90, 30, 7], needs_review: false, review_reasons: [] });
  const post = (payload: unknown) => new Request('http://localhost/api/documents', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });

  it('rejects an encrypted_payload string over 15,000,000 characters before anything is base64-decoded', async () => {
    const db = store(); const decode = vi.spyOn(globalThis, 'atob');
    try {
      const response = await handleCreateEncryptedDocument(post(bodyWith('A'.repeat(15_000_001))), { store: db });
      expect(response.status).toBe(400); expect(await response.json()).toEqual({ error: 'invalid_request' });
      expect(db.rows).toHaveLength(0);
      expect(decode).not.toHaveBeenCalled();
    } finally { decode.mockRestore(); }
  });
  it('413s a body that is far past the cap without parsing it, and keeps the real 1.4 MB limit on the decoded bytes', async () => {
    const db = store();
    const huge = await handleCreateEncryptedDocument(post(bodyWith('A'.repeat(16_000_000))), { store: db });
    expect(huge.status).toBe(413); expect(await huge.json()).toEqual({ error: 'body_too_large' });
    // Under 15,000,000 characters but over the true limit: the decoded-size check still rejects it.
    const overLimit = await handleCreateEncryptedDocument(post(bodyWith('A'.repeat(4_000_000))), { store: db });
    expect(overLimit.status).toBe(400); expect(await overLimit.json()).toEqual({ error: 'invalid_payload' });
    expect(db.rows).toHaveLength(0);
  });
  it('rejects passphrases and raw identifier fields before persistence', async () => {
    const db = store(); const response = await handleCreateEncryptedDocument(new Request('http://localhost/api/documents', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passphrase: 'secret', identifier: '123456789', encrypted_payload: 'AA==', iv: 'AA==' }) }), { store: db });
    expect(response.status).toBe(400); expect(db.rows).toHaveLength(0);
  });
});
