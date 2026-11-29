// The single vault key record, stored in vault_envelopes. The row is public key material: the salt, the wrapped
// document key and its IV, the canary, and the KDF settings. Reads and writes go through the shared SqlStore, so
// SQLite and Cloudflare D1 store the same row with the same statements.
import { sameEnvelopeRecord, type VaultEnvelopeRecord } from '@/lib/security/vaultEnvelope';
import type { SqlStore } from './store';

const COLUMNS =
  'vault_id, crypto_version, kdf, iterations, salt_b64, wrap_iv_b64, wrapped_dek_b64, canary_iv_b64, canary_b64, created_at, updated_at';
const INSERT = `INSERT INTO vault_envelopes (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

/** `created`: stored now. `unchanged`: the same record was already stored. `conflict`: another record is stored. */
export type SaveOutcome = 'created' | 'unchanged' | 'conflict';

interface EnvelopeRow {
  vault_id: string;
  crypto_version: number;
  kdf: string;
  iterations: number;
  salt_b64: string;
  wrap_iv_b64: string;
  wrapped_dek_b64: string;
  canary_iv_b64: string;
  canary_b64: string;
  created_at: string;
  updated_at: string;
}

/** The stored key record, or null when this device has no safe yet. */
export async function readStoredEnvelope(store: SqlStore): Promise<VaultEnvelopeRecord | null> {
  const row = await store.first<EnvelopeRow>(`SELECT ${COLUMNS} FROM vault_envelopes LIMIT 1`);
  if (row === null) return null;
  return {
    vault_id: row.vault_id,
    crypto_version: 1,
    kdf: 'PBKDF2-HMAC-SHA256',
    iterations: row.iterations as VaultEnvelopeRecord['iterations'],
    salt_b64: row.salt_b64,
    wrap_iv_b64: row.wrap_iv_b64,
    wrapped_dek_b64: row.wrapped_dek_b64,
    canary_iv_b64: row.canary_iv_b64,
    canary_b64: row.canary_b64,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * Stores the record when the device has none. An identical record is "unchanged". A different one is a
 * "conflict", and the stored key is never replaced, because documents are sealed under it.
 */
export async function saveStoredEnvelope(store: SqlStore, record: VaultEnvelopeRecord): Promise<SaveOutcome> {
  const existing = await readStoredEnvelope(store);
  if (existing !== null) return sameEnvelopeRecord(existing, record) ? 'unchanged' : 'conflict';
  try {
    await store.run(INSERT, [
      record.vault_id,
      record.crypto_version,
      record.kdf,
      record.iterations,
      record.salt_b64,
      record.wrap_iv_b64,
      record.wrapped_dek_b64,
      record.canary_iv_b64,
      record.canary_b64,
      record.created_at,
      record.updated_at,
    ]);
    return 'created';
  } catch (error) {
    // Two setups at once: the second insert loses, and the stored record decides the outcome.
    const raced = await readStoredEnvelope(store);
    if (raced !== null) return sameEnvelopeRecord(raced, record) ? 'unchanged' : 'conflict';
    throw error;
  }
}
