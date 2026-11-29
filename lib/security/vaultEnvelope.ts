// The vault key record in the shape it is stored and sent: public key material only. A record holds the salt,
// the wrapped document key and its IV, the canary, and the KDF settings. It never holds a passphrase or a raw key.
// The module is isomorphic, so the browser and the server validate a record with the same rules.

import { z } from 'zod';
import type { PublicVaultEnvelope } from '@/lib/documents/types';
import {
  AES_GCM_IV_BYTES,
  AES_GCM_KEY_BYTES,
  AES_GCM_TAG_BYTES,
  CANARY,
  PBKDF2_ITERATIONS,
  VAULT_SALT_BYTES,
  fromBase64,
} from '@/lib/security/vaultCrypto';

const CANARY_BYTES = new TextEncoder().encode(CANARY).length + AES_GCM_TAG_BYTES;

function decodesTo(value: string, byteLength: number): boolean {
  try {
    return fromBase64(value).length === byteLength;
  } catch {
    return false;
  }
}

/** The vault_envelopes row, as JSON. Every field is public by design: the wrapped key opens only with the passphrase. */
export const vaultEnvelopeRecordSchema = z.strictObject({
  vault_id: z.string().min(1).max(128),
  crypto_version: z.literal(1),
  kdf: z.literal('PBKDF2-HMAC-SHA256'),
  iterations: z.literal(PBKDF2_ITERATIONS),
  salt_b64: z.string().refine((value) => decodesTo(value, VAULT_SALT_BYTES), 'not a key salt'),
  wrap_iv_b64: z.string().refine((value) => decodesTo(value, AES_GCM_IV_BYTES), 'not a 12-byte IV'),
  wrapped_dek_b64: z
    .string()
    .refine((value) => decodesTo(value, AES_GCM_KEY_BYTES + AES_GCM_TAG_BYTES), 'not a wrapped key'),
  canary_iv_b64: z.string().refine((value) => decodesTo(value, AES_GCM_IV_BYTES), 'not a 12-byte IV'),
  canary_b64: z.string().refine((value) => decodesTo(value, CANARY_BYTES), 'not a key canary'),
  created_at: z.string().min(1).max(64),
  updated_at: z.string().min(1).max(64),
});

export type VaultEnvelopeRecord = z.infer<typeof vaultEnvelopeRecordSchema>;

/** A random identifier for one safe, bound into its key wrap. It is generated in the browser and never reused. */
export function newVaultId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function toPublicEnvelope(record: VaultEnvelopeRecord): PublicVaultEnvelope {
  return {
    vaultId: record.vault_id,
    cryptoVersion: 1,
    kdf: 'PBKDF2-HMAC-SHA256',
    iterations: record.iterations,
    saltB64: record.salt_b64,
    wrapIvB64: record.wrap_iv_b64,
    wrappedDekB64: record.wrapped_dek_b64,
    canaryIvB64: record.canary_iv_b64,
    canaryB64: record.canary_b64,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

export function toRecord(envelope: PublicVaultEnvelope): VaultEnvelopeRecord {
  return {
    vault_id: envelope.vaultId,
    crypto_version: 1,
    kdf: 'PBKDF2-HMAC-SHA256',
    iterations: envelope.iterations,
    salt_b64: envelope.saltB64,
    wrap_iv_b64: envelope.wrapIvB64,
    wrapped_dek_b64: envelope.wrappedDekB64,
    canary_iv_b64: envelope.canaryIvB64,
    canary_b64: envelope.canaryB64,
    created_at: envelope.createdAt,
    updated_at: envelope.updatedAt,
  };
}

export function sameEnvelopeRecord(first: VaultEnvelopeRecord, second: VaultEnvelopeRecord): boolean {
  return (Object.keys(first) as Array<keyof VaultEnvelopeRecord>).every((key) => first[key] === second[key]);
}
