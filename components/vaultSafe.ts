// The browser's half of the vault key record. The Vault Password is used here and nowhere else: it derives the key
// that unwraps the stored document key. Only public material (salt, wrapped key, canary) crosses to the server, through
// the envelope endpoint.
import { createVaultEnvelope, verifyAndUnwrapEnvelope } from '@/lib/security/vaultCrypto';
import { newVaultId, toPublicEnvelope, toRecord, vaultEnvelopeRecordSchema, type VaultEnvelopeRecord } from '@/lib/security/vaultEnvelope';

export const ENVELOPE_ENDPOINT = '/api/vault/envelope';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const browserFetch: FetchLike = (input, init) => fetch(input, init);

/** The stored key record, or null when no safe has been set up on this device. */
export async function fetchStoredEnvelope(fetcher: FetchLike = browserFetch): Promise<VaultEnvelopeRecord | null> {
  const response = await fetcher(ENVELOPE_ENDPOINT, { cache: 'no-store' });
  if (!response.ok) throw new Error(`The safe record could not be read (${response.status}).`);
  const body = (await response.json()) as { envelope?: unknown };
  if (body.envelope === null || body.envelope === undefined) return null;
  const parsed = vaultEnvelopeRecordSchema.safeParse(body.envelope);
  if (!parsed.success) throw new Error('The stored safe record is not valid.');
  return parsed.data;
}

export type SafeOpening = { status: 'ok'; dek: CryptoKey; record: VaultEnvelopeRecord } | { status: 'missing' } | { status: 'wrong' };

/** Unwraps the stored key with the Vault Password, in this browser only. A wrong password unwraps nothing. */
export async function openSafe(passphrase: string, fetcher: FetchLike = browserFetch): Promise<SafeOpening> {
  const record = await fetchStoredEnvelope(fetcher);
  if (record === null) return { status: 'missing' };
  try {
    const dek = await verifyAndUnwrapEnvelope(passphrase, toPublicEnvelope(record));
    return { status: 'ok', dek, record };
  } catch {
    return { status: 'wrong' };
  }
}

export type SafeCreation = { status: 'created'; dek: CryptoKey; record: VaultEnvelopeRecord } | { status: 'exists' };

/**
 * Creates the safe's key and stores its public record. The key is then unwrapped from the stored copy, so this setup
 * and every later unlock use the same stored record.
 */
export async function createSafe(passphrase: string, now: string, fetcher: FetchLike = browserFetch): Promise<SafeCreation> {
  const created = await createVaultEnvelope(passphrase, newVaultId(), now);
  const response = await fetcher(ENVELOPE_ENDPOINT, {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(toRecord(created.envelope)),
  });
  if (response.status === 409) return { status: 'exists' };
  if (!response.ok) throw new Error(`The safe could not be saved (${response.status}).`);
  const stored = await fetchStoredEnvelope(fetcher);
  if (stored === null) throw new Error('The safe was saved but could not be read back.');
  const dek = await verifyAndUnwrapEnvelope(passphrase, toPublicEnvelope(stored));
  return { status: 'created', dek, record: stored };
}
