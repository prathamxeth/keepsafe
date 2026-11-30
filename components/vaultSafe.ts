// The browser's half of the vault key record. The Vault Password is used here and nowhere else: it derives the key
// that unwraps the stored document key. Only public material (salt, wrapped key, canary) crosses to the server, through
// the envelope endpoint.
import { apiFetch } from '@/lib/client/apiFetch';
import { createVaultEnvelope, openMetadata, verifyAndUnwrapEnvelope } from '@/lib/security/vaultCrypto';
import { newVaultId, toPublicEnvelope, toRecord, vaultEnvelopeRecordSchema, type VaultEnvelopeRecord } from '@/lib/security/vaultEnvelope';
import { listVaultDocuments } from './vaultDocuments';

export const ENVELOPE_ENDPOINT = '/api/vault/envelope';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const browserFetch: FetchLike = (input, init) => apiFetch(input, init);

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

export type SafeUnlock = { status: 'ok'; dek: CryptoKey } | { status: 'wrong' } | { status: 'unrecoverable' };

/**
 * Opens the safe on this device with the Vault Password, in this browser only.
 *
 * - A stored key record is unwrapped, so every session uses the same key.
 * - No key record and no documents: the safe is new, so one is created and stored.
 * - No key record but documents the server sealed with the password (made before key records existed): the password
 *   is checked against the newest of them here, and only then is a key record created and stored.
 * - No key record and only browser-encrypted documents: their key was never saved, so nothing can open them.
 */
export async function unlockSafe(passphrase: string, fetcher: FetchLike = browserFetch): Promise<SafeUnlock> {
  const opened = await openSafe(passphrase, fetcher);
  if (opened.status === 'ok') return { status: 'ok', dek: opened.dek };
  if (opened.status === 'wrong') return { status: 'wrong' };

  const { documents } = await listVaultDocuments(fetcher);
  const newest = documents.find((document) => document.payload_kind === 'file');
  if (documents.length > 0) {
    if (newest === undefined) return { status: 'unrecoverable' };
    try {
      await openMetadata({ passphrase, encrypted_metadata: newest.encrypted_metadata, iv: newest.iv });
    } catch {
      return { status: 'wrong' };
    }
  }
  const created = await createSafe(passphrase, new Date().toISOString(), fetcher);
  if (created.status === 'created') return { status: 'ok', dek: created.dek };
  // Another tab created the safe first. Its record decides.
  const again = await openSafe(passphrase, fetcher);
  return again.status === 'ok' ? { status: 'ok', dek: again.dek } : { status: 'wrong' };
}
