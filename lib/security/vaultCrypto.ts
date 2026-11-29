import type { PublicVaultEnvelope } from '@/lib/documents/types';

/**
 * Isomorphic vault cryptography built only on Web Crypto. The module is safe to import from
 * browser code, Node 22, and Cloudflare Workers: it has no Node cipher, filesystem, or key-store
 * dependency.
 */
export const CRYPTO_VERSION = 1 as const;
export const PBKDF2_ALGORITHM = 'PBKDF2-HMAC-SHA256' as const;
export const PBKDF2_ITERATIONS = 600_000;
export const VAULT_SALT_BYTES = 16;
export const AES_GCM_KEY_BITS = 256;
export const AES_GCM_KEY_BYTES = AES_GCM_KEY_BITS / 8;
export const AES_GCM_IV_BYTES = 12;
export const AES_GCM_TAG_BYTES = 16;
export const CANARY = 'PAPERTRAIL_VAULT_OK' as const;

export const MIN_PASSPHRASE_LENGTH = 8;
export const MAX_PASSPHRASE_LENGTH = 256;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const AES_GCM_TAG_LENGTH = AES_GCM_TAG_BYTES * 8;
const CANARY_BYTES = encoder.encode(CANARY);

type CryptoBuffer = BufferSource;

export class VaultCryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VaultCryptoError';
  }
}

/**
 * Deliberately generic for wrong passphrases, failed authentication, malformed envelopes, and
 * canary mismatches. Callers cannot distinguish a bad passphrase from a tampered vault.
 */
export class VaultDecryptError extends VaultCryptoError {
  constructor() {
    super('Could not unlock the vault. The passphrase or vault data is invalid.');
    this.name = 'VaultDecryptError';
  }
}

/** Preferred name for the generic authentication failure. */
export class WrongPassphraseError extends VaultDecryptError {
  constructor() {
    super();
    this.name = 'WrongPassphraseError';
  }
}

function webCrypto(): Crypto {
  const value = globalThis.crypto;
  if (value === undefined || value.subtle === undefined) {
    throw new VaultCryptoError('Web Crypto is unavailable');
  }
  return value;
}

function asBufferSource(bytes: Uint8Array): CryptoBuffer {
  return bytes as unknown as CryptoBuffer;
}

function randomBytes(length: number): Uint8Array {
  if (!Number.isInteger(length) || length < 0) throw new VaultCryptoError('invalid random byte length');
  return webCrypto().getRandomValues(new Uint8Array(length));
}

function validatePassphrase(passphrase: unknown): string {
  if (typeof passphrase !== 'string') throw new VaultCryptoError('passphrase must be a string');
  const normalized = passphrase.normalize('NFKC');
  const characters = [...normalized].length;
  if (characters < MIN_PASSPHRASE_LENGTH) {
    throw new VaultCryptoError(`passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters`);
  }
  if (characters > MAX_PASSPHRASE_LENGTH) {
    throw new VaultCryptoError(`passphrase must be at most ${MAX_PASSPHRASE_LENGTH} characters`);
  }
  return normalized;
}

/** True when the passphrase meets the browser-side length rules. Never throws. */
export function isAcceptablePassphrase(passphrase: unknown): passphrase is string {
  try {
    validatePassphrase(passphrase);
    return true;
  } catch {
    return false;
  }
}

function validateSalt(salt: Uint8Array): void {
  if (!(salt instanceof Uint8Array) || salt.length !== VAULT_SALT_BYTES) {
    throw new VaultCryptoError('invalid vault salt');
  }
}

function validateVaultId(vaultId: string): void {
  if (typeof vaultId !== 'string' || vaultId.trim().length === 0 || vaultId.length > 100) {
    throw new VaultCryptoError('invalid vault id');
  }
}

function validateNow(now: string): void {
  if (typeof now !== 'string' || now.length === 0) throw new VaultCryptoError('invalid envelope timestamp');
}

export function toBase64(bytes: Uint8Array): string {
  if (!(bytes instanceof Uint8Array)) throw new VaultCryptoError('bytes must be a Uint8Array');
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function fromBase64(value: string): Uint8Array {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) {
    throw new VaultCryptoError('invalid base64');
  }
  let binary: string;
  try {
    binary = atob(value);
  } catch {
    throw new VaultCryptoError('invalid base64');
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Derives the non-extractable AES-GCM KEK from the normalized passphrase and 16-byte salt. */
export async function deriveKek(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const normalized = validatePassphrase(passphrase);
  validateSalt(salt);
  const crypto = webCrypto();
  const material = await crypto.subtle.importKey('raw', asBufferSource(encoder.encode(normalized)), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: asBufferSource(salt), iterations: PBKDF2_ITERATIONS },
    material,
    { name: 'AES-GCM', length: AES_GCM_KEY_BITS },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function importDek(raw: Uint8Array): Promise<CryptoKey> {
  if (raw.length !== AES_GCM_KEY_BYTES) throw new VaultCryptoError('invalid document key');
  return webCrypto().subtle.importKey('raw', asBufferSource(raw), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function aesEncrypt(key: CryptoKey, iv: Uint8Array, plaintext: Uint8Array, aad: Uint8Array): Promise<Uint8Array> {
  if (iv.length !== AES_GCM_IV_BYTES) throw new VaultCryptoError('invalid AES-GCM IV');
  const output = await webCrypto().subtle.encrypt(
    { name: 'AES-GCM', iv: asBufferSource(iv), additionalData: asBufferSource(aad), tagLength: AES_GCM_TAG_LENGTH },
    key,
    asBufferSource(plaintext),
  );
  return new Uint8Array(output);
}

async function aesDecrypt(key: CryptoKey, iv: Uint8Array, ciphertext: Uint8Array, aad: Uint8Array): Promise<Uint8Array> {
  if (iv.length !== AES_GCM_IV_BYTES || ciphertext.length < AES_GCM_TAG_BYTES) throw new VaultCryptoError('invalid AES-GCM ciphertext');
  const output = await webCrypto().subtle.decrypt(
    { name: 'AES-GCM', iv: asBufferSource(iv), additionalData: asBufferSource(aad), tagLength: AES_GCM_TAG_LENGTH },
    key,
    asBufferSource(ciphertext),
  );
  return new Uint8Array(output);
}

function envelopeAad(vaultId: string, purpose: 'wrap' | 'canary'): Uint8Array {
  return encoder.encode(JSON.stringify({ cryptoVersion: CRYPTO_VERSION, purpose, vaultId }));
}

function genericUnlockFailure(): WrongPassphraseError {
  return new WrongPassphraseError();
}

function decodeEnvelope(envelope: PublicVaultEnvelope): {
  salt: Uint8Array;
  wrapIv: Uint8Array;
  wrappedDek: Uint8Array;
  canaryIv: Uint8Array;
  canary: Uint8Array;
} {
  if (
    envelope === null ||
    typeof envelope !== 'object' ||
    envelope.cryptoVersion !== CRYPTO_VERSION ||
    envelope.kdf !== PBKDF2_ALGORITHM ||
    envelope.iterations !== PBKDF2_ITERATIONS
  ) throw genericUnlockFailure();
  validateVaultId(envelope.vaultId);
  const salt = fromBase64(envelope.saltB64);
  const wrapIv = fromBase64(envelope.wrapIvB64);
  const wrappedDek = fromBase64(envelope.wrappedDekB64);
  const canaryIv = fromBase64(envelope.canaryIvB64);
  const canary = fromBase64(envelope.canaryB64);
  if (
    salt.length !== VAULT_SALT_BYTES ||
    wrapIv.length !== AES_GCM_IV_BYTES ||
    wrappedDek.length !== AES_GCM_KEY_BYTES + AES_GCM_TAG_BYTES ||
    canaryIv.length !== AES_GCM_IV_BYTES ||
    canary.length !== CANARY_BYTES.length + AES_GCM_TAG_BYTES
  ) throw genericUnlockFailure();
  return { salt, wrapIv, wrappedDek, canaryIv, canary };
}

async function unwrapAndVerify(passphrase: string, envelope: PublicVaultEnvelope): Promise<{ dek: CryptoKey; raw: Uint8Array }> {
  const encoded = decodeEnvelope(envelope);
  const kek = await deriveKek(passphrase, encoded.salt);
  const raw = await aesDecrypt(kek, encoded.wrapIv, encoded.wrappedDek, envelopeAad(envelope.vaultId, 'wrap'));
  if (raw.length !== AES_GCM_KEY_BYTES) throw genericUnlockFailure();
  const dek = await importDek(raw);
  const canary = await aesDecrypt(dek, encoded.canaryIv, encoded.canary, envelopeAad(envelope.vaultId, 'canary'));
  let canaryText: string;
  try {
    canaryText = decoder.decode(canary);
  } catch {
    throw genericUnlockFailure();
  }
  if (canaryText !== CANARY) throw genericUnlockFailure();
  return { dek, raw };
}

/** Creates a new vault DEK, passphrase-derived KEK, authenticated wrap, and exact canary. */
export async function createVaultEnvelope(
  passphrase: string,
  vaultId: string,
  now: string,
): Promise<{ envelope: PublicVaultEnvelope; dek: CryptoKey }> {
  validatePassphrase(passphrase);
  validateVaultId(vaultId);
  validateNow(now);
  const salt = randomBytes(VAULT_SALT_BYTES);
  const kek = await deriveKek(passphrase, salt);
  const rawDek = randomBytes(AES_GCM_KEY_BYTES);
  const dek = await importDek(rawDek);
  const wrapIv = randomBytes(AES_GCM_IV_BYTES);
  const canaryIv = randomBytes(AES_GCM_IV_BYTES);
  try {
    const wrappedDek = await aesEncrypt(kek, wrapIv, rawDek, envelopeAad(vaultId, 'wrap'));
    const canary = await aesEncrypt(dek, canaryIv, CANARY_BYTES, envelopeAad(vaultId, 'canary'));
    return {
      envelope: {
        vaultId,
        cryptoVersion: CRYPTO_VERSION,
        kdf: PBKDF2_ALGORITHM,
        iterations: PBKDF2_ITERATIONS,
        saltB64: toBase64(salt),
        wrapIvB64: toBase64(wrapIv),
        wrappedDekB64: toBase64(wrappedDek),
        canaryIvB64: toBase64(canaryIv),
        canaryB64: toBase64(canary),
        createdAt: now,
        updatedAt: now,
      },
      dek,
    };
  } finally {
    rawDek.fill(0);
  }
}

/** Locally unwraps and canary-verifies an envelope. All authentication failures are generic. */
export async function verifyAndUnwrapEnvelope(passphrase: string, envelope: PublicVaultEnvelope): Promise<CryptoKey> {
  let raw: Uint8Array | undefined;
  try {
    const result = await unwrapAndVerify(passphrase, envelope);
    raw = result.raw;
    return result.dek;
  } catch {
    throw genericUnlockFailure();
  } finally {
    raw?.fill(0);
  }
}

/**
 * True when the envelope's canary decrypts under this document key, which means the envelope belongs to the same
 * safe. The key bytes never leave the browser, and nothing decrypted here is stored.
 */
export async function envelopeUsesKey(dek: CryptoKey, envelope: PublicVaultEnvelope): Promise<boolean> {
  try {
    const encoded = decodeEnvelope(envelope);
    const canary = await aesDecrypt(dek, encoded.canaryIv, encoded.canary, envelopeAad(envelope.vaultId, 'canary'));
    return decoder.decode(canary) === CANARY;
  } catch {
    return false;
  }
}

/** Encrypts a payload with a fresh 12-byte IV. AES-GCM appends its 16-byte authentication tag. */
export async function encryptPayload(
  dek: CryptoKey,
  plaintext: Uint8Array,
  aad: Uint8Array,
): Promise<{ ciphertext: Uint8Array; iv: Uint8Array }> {
  const iv = randomBytes(AES_GCM_IV_BYTES);
  const ciphertext = await aesEncrypt(dek, iv, plaintext, aad);
  return { ciphertext, iv };
}

/** Decrypts an authenticated payload and hides all authentication details behind one error. */
export async function decryptPayload(
  dek: CryptoKey,
  ciphertext: Uint8Array,
  iv: Uint8Array,
  aad: Uint8Array,
): Promise<Uint8Array> {
  try {
    return await aesDecrypt(dek, iv, ciphertext, aad);
  } catch {
    throw genericUnlockFailure();
  }
}

/** Re-wraps the same DEK with a new salt and KEK. Document ciphertexts and IVs are untouched. */
export async function rewrapDek(
  oldPassphrase: string,
  newPassphrase: string,
  envelope: PublicVaultEnvelope,
  now: string,
): Promise<PublicVaultEnvelope> {
  validatePassphrase(newPassphrase);
  validateNow(now);
  let raw: Uint8Array | undefined;
  try {
    const result = await unwrapAndVerify(oldPassphrase, envelope);
    raw = result.raw;
    const salt = randomBytes(VAULT_SALT_BYTES);
    const kek = await deriveKek(newPassphrase, salt);
    const wrapIv = randomBytes(AES_GCM_IV_BYTES);
    const canaryIv = randomBytes(AES_GCM_IV_BYTES);
    const wrappedDek = await aesEncrypt(kek, wrapIv, raw, envelopeAad(envelope.vaultId, 'wrap'));
    const canary = await aesEncrypt(result.dek, canaryIv, CANARY_BYTES, envelopeAad(envelope.vaultId, 'canary'));
    return {
      vaultId: envelope.vaultId,
      cryptoVersion: CRYPTO_VERSION,
      kdf: PBKDF2_ALGORITHM,
      iterations: PBKDF2_ITERATIONS,
      saltB64: toBase64(salt),
      wrapIvB64: toBase64(wrapIv),
      wrappedDekB64: toBase64(wrappedDek),
      canaryIvB64: toBase64(canaryIv),
      canaryB64: toBase64(canary),
      createdAt: envelope.createdAt,
      updatedAt: now,
    };
  } catch {
    throw genericUnlockFailure();
  } finally {
    raw?.fill(0);
  }
}

/*
 * Compatibility adapters for the pre-vault document service. They remain Web Crypto-only so the
 * current receipt/document lane compiles until its later API migration replaces these functions.
 * New vault code must use the public-envelope functions above.
 */
export interface Envelope {
  v: 1;
  alg: 'AES-256-GCM';
  kdf: { name: 'PBKDF2-SHA256'; iterations: number; salt: string };
  wrap: { iv: string; key: string };
  ct: string;
}

export interface SealedDocument {
  encrypted_metadata: string;
  iv: string;
  file: Uint8Array | null;
}

const legacyAad = (purpose: 'wrap' | 'meta' | 'file'): Uint8Array => encoder.encode(`papertrail:legacy:${purpose}:v1`);

async function legacyOpenKey(passphrase: string, envelope: Envelope): Promise<CryptoKey> {
  try {
    if (envelope.v !== 1 || envelope.alg !== 'AES-256-GCM' || envelope.kdf.name !== 'PBKDF2-SHA256') throw genericUnlockFailure();
    if (envelope.kdf.iterations !== PBKDF2_ITERATIONS) throw genericUnlockFailure();
    const salt = fromBase64(envelope.kdf.salt);
    const wrapIv = fromBase64(envelope.wrap.iv);
    const wrapped = fromBase64(envelope.wrap.key);
    if (salt.length !== VAULT_SALT_BYTES || wrapIv.length !== AES_GCM_IV_BYTES || wrapped.length !== AES_GCM_KEY_BYTES + AES_GCM_TAG_BYTES) throw genericUnlockFailure();
    const kek = await deriveKek(passphrase, salt);
    const raw = await aesDecrypt(kek, wrapIv, wrapped, legacyAad('wrap'));
    try {
      return await importDek(raw);
    } finally {
      raw.fill(0);
    }
  } catch {
    throw genericUnlockFailure();
  }
}

/** @deprecated Use createVaultEnvelope and encryptPayload. */
export async function sealDocument(input: { passphrase: string; metadata: unknown; file?: Uint8Array | null }): Promise<SealedDocument> {
  const salt = randomBytes(VAULT_SALT_BYTES);
  const kek = await deriveKek(input.passphrase, salt);
  const rawDek = randomBytes(AES_GCM_KEY_BYTES);
  const dek = await importDek(rawDek);
  try {
    const wrapIv = randomBytes(AES_GCM_IV_BYTES);
    const wrapped = await aesEncrypt(kek, wrapIv, rawDek, legacyAad('wrap'));
    const json = JSON.stringify(input.metadata);
    if (json === undefined) throw new VaultCryptoError('metadata is not JSON-serializable');
    const metaIv = randomBytes(AES_GCM_IV_BYTES);
    const metaCipher = await aesEncrypt(dek, metaIv, encoder.encode(json), legacyAad('meta'));
    let file: Uint8Array | null = null;
    if (input.file !== undefined && input.file !== null) {
      const fileIv = randomBytes(AES_GCM_IV_BYTES);
      const fileCipher = await aesEncrypt(dek, fileIv, input.file, legacyAad('file'));
      file = new Uint8Array(fileIv.length + fileCipher.length);
      file.set(fileIv);
      file.set(fileCipher, fileIv.length);
    }
    return {
      encrypted_metadata: JSON.stringify({ v: 1, alg: 'AES-256-GCM', kdf: { name: 'PBKDF2-SHA256', iterations: PBKDF2_ITERATIONS, salt: toBase64(salt) }, wrap: { iv: toBase64(wrapIv), key: toBase64(wrapped) }, ct: toBase64(metaCipher) }),
      iv: toBase64(metaIv),
      file,
    };
  } finally {
    rawDek.fill(0);
  }
}

/** @deprecated Use verifyAndUnwrapEnvelope and decryptPayload. */
export async function openMetadata<T = unknown>(input: { passphrase: string; encrypted_metadata: string; iv: string }): Promise<T> {
  let envelope: Envelope;
  try {
    envelope = JSON.parse(input.encrypted_metadata) as Envelope;
  } catch {
    throw genericUnlockFailure();
  }
  const dek = await legacyOpenKey(input.passphrase, envelope);
  try {
    const plain = await aesDecrypt(dek, fromBase64(input.iv), fromBase64(envelope.ct), legacyAad('meta'));
    return JSON.parse(decoder.decode(plain)) as T;
  } catch {
    throw genericUnlockFailure();
  }
}

/** @deprecated Use decryptPayload. */
export async function openFile(input: { passphrase: string; encrypted_metadata: string; file: Uint8Array }): Promise<Uint8Array> {
  if (input.file.length < AES_GCM_IV_BYTES + AES_GCM_TAG_BYTES) throw genericUnlockFailure();
  let envelope: Envelope;
  try {
    envelope = JSON.parse(input.encrypted_metadata) as Envelope;
  } catch {
    throw genericUnlockFailure();
  }
  const dek = await legacyOpenKey(input.passphrase, envelope);
  try {
    return await aesDecrypt(dek, input.file.subarray(0, AES_GCM_IV_BYTES), input.file.subarray(AES_GCM_IV_BYTES), legacyAad('file'));
  } catch {
    throw genericUnlockFailure();
  }
}

/** @deprecated Use verifyAndUnwrapEnvelope. */
export async function checkPassphrase(input: { passphrase: string; encrypted_metadata: string; iv: string }): Promise<boolean> {
  try {
    await openMetadata(input);
    return true;
  } catch (error) {
    if (error instanceof VaultCryptoError) return false;
    throw error;
  }
}
