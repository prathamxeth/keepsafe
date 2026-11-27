import { describe, expect, it } from 'vitest';
import {
  AES_GCM_IV_BYTES,
  AES_GCM_KEY_BITS,
  AES_GCM_TAG_BYTES,
  CANARY,
  PBKDF2_ALGORITHM,
  PBKDF2_ITERATIONS,
  VAULT_SALT_BYTES,
  WrongPassphraseError,
  createVaultEnvelope,
  decryptPayload,
  encryptPayload,
  fromBase64,
  rewrapDek,
  verifyAndUnwrapEnvelope,
} from '@/lib/security/vaultCrypto';

const PASS = 'correct horse battery staple';
const VAULT_ID = 'household-vault';
const NOW = '2026-01-02T03:04:05.000Z';

async function failureShape(operation: Promise<unknown>): Promise<{ name: string; message: string }> {
  try {
    await operation;
  } catch (error) {
    if (error instanceof Error) return { name: error.name, message: error.message };
  }
  throw new Error('operation unexpectedly succeeded');
}

describe('portable Web Crypto vault envelope', () => {
  it('creates and verifies the exact public envelope contract', async () => {
    const { envelope } = await createVaultEnvelope(PASS, VAULT_ID, NOW);

    expect(envelope).toMatchObject({
      vaultId: VAULT_ID,
      cryptoVersion: 1,
      kdf: PBKDF2_ALGORITHM,
      iterations: PBKDF2_ITERATIONS,
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(PBKDF2_ITERATIONS).toBe(600_000);
    expect(AES_GCM_KEY_BITS).toBe(256);
    expect(fromBase64(envelope.saltB64)).toHaveLength(VAULT_SALT_BYTES);
    expect(fromBase64(envelope.wrapIvB64)).toHaveLength(AES_GCM_IV_BYTES);
    expect(fromBase64(envelope.wrappedDekB64)).toHaveLength(32 + AES_GCM_TAG_BYTES);
    expect(fromBase64(envelope.canaryIvB64)).toHaveLength(AES_GCM_IV_BYTES);
    expect(fromBase64(envelope.canaryB64)).toHaveLength(new TextEncoder().encode(CANARY).length + AES_GCM_TAG_BYTES);
    await expect(verifyAndUnwrapEnvelope(PASS, envelope)).resolves.toBeInstanceOf(CryptoKey);
  });

  it('uses authenticated payload encryption with a fresh IV and tag', async () => {
    const { dek } = await createVaultEnvelope(PASS, VAULT_ID, NOW);
    const plaintext = new TextEncoder().encode('encrypted document payload');
    const aad = new TextEncoder().encode('{"vaultId":"household-vault","purpose":"document"}');
    const encrypted = await encryptPayload(dek, plaintext, aad);

    expect(encrypted.iv).toHaveLength(AES_GCM_IV_BYTES);
    expect(encrypted.ciphertext).toHaveLength(plaintext.length + AES_GCM_TAG_BYTES);
    await expect(decryptPayload(dek, encrypted.ciphertext, encrypted.iv, aad)).resolves.toEqual(plaintext);
    await expect(decryptPayload(dek, encrypted.ciphertext, encrypted.iv, new TextEncoder().encode('wrong-aad'))).rejects.toBeInstanceOf(WrongPassphraseError);
  });

  it('normalizes wrong passphrase and tamper failures to the same error shape', async () => {
    const { envelope } = await createVaultEnvelope(PASS, VAULT_ID, NOW);
    const tampered = { ...envelope, canaryB64: `${envelope.canaryB64.slice(0, -2)}${envelope.canaryB64.endsWith('AA') ? 'AQ' : 'AA'}` };
    const wrong = await failureShape(verifyAndUnwrapEnvelope('a different passphrase', envelope));
    const damaged = await failureShape(verifyAndUnwrapEnvelope(PASS, tampered));

    expect(wrong).toEqual(damaged);
    expect(wrong.name).toBe('WrongPassphraseError');
  });

  it('rewraps the same DEK without changing encrypted document bytes or IV', async () => {
    const created = await createVaultEnvelope(PASS, VAULT_ID, NOW);
    const aad = new TextEncoder().encode('{"vaultId":"household-vault","documentId":42,"cryptoVersion":1}');
    const encrypted = await encryptPayload(created.dek, new TextEncoder().encode('private document bytes'), aad);
    const originalIv = encrypted.iv.slice();
    const originalCiphertext = encrypted.ciphertext.slice();
    const changed = await rewrapDek(PASS, 'new correct horse battery staple', created.envelope, '2026-01-03T03:04:05.000Z');
    const newDek = await verifyAndUnwrapEnvelope('new correct horse battery staple', changed);

    expect(changed.createdAt).toBe(created.envelope.createdAt);
    expect(changed.updatedAt).toBe('2026-01-03T03:04:05.000Z');
    expect(changed.saltB64).not.toBe(created.envelope.saltB64);
    expect(changed.wrapIvB64).not.toBe(created.envelope.wrapIvB64);
    expect(changed.wrappedDekB64).not.toBe(created.envelope.wrappedDekB64);
    expect(changed.canaryIvB64).not.toBe(created.envelope.canaryIvB64);
    expect(Array.from(encrypted.iv)).toEqual(Array.from(originalIv));
    expect(Array.from(encrypted.ciphertext)).toEqual(Array.from(originalCiphertext));
    await expect(decryptPayload(newDek, encrypted.ciphertext, encrypted.iv, aad)).resolves.toEqual(new TextEncoder().encode('private document bytes'));
    await expect(verifyAndUnwrapEnvelope(PASS, changed)).rejects.toBeInstanceOf(WrongPassphraseError);
  });
});
