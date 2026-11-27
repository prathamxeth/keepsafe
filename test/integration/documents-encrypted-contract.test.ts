import { describe, expect, it } from 'vitest';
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
  it('rejects passphrases and raw identifier fields before persistence', async () => {
    const db = store(); const response = await handleCreateEncryptedDocument(new Request('http://localhost/api/documents', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passphrase: 'secret', identifier: '123456789', encrypted_payload: 'AA==', iv: 'AA==' }) }), { store: db });
    expect(response.status).toBe(400); expect(db.rows).toHaveLength(0);
  });
});
