import { describe, expect, it } from 'vitest';
import {
  PBKDF2_ITERATIONS,
  VaultCryptoError,
  VaultDecryptError,
  checkPassphrase,
  fromBase64,
  isAcceptablePassphrase,
  openFile,
  openMetadata,
  sealDocument,
  toBase64,
} from '@/lib/security/vaultCrypto';

const PASS = 'correct horse battery staple';
const META = { identifier: '2345 6789 0124', dob: '1990-05-17', address: '12 MG Road, Pune', notes: 'renew early' };

describe('sealDocument / openMetadata', () => {
  it('round-trips metadata and a file', async () => {
    const file = new Uint8Array([0, 1, 2, 253, 254, 255, 128, 37]);
    const sealed = await sealDocument({ passphrase: PASS, metadata: META, file });
    expect(await openMetadata({ passphrase: PASS, encrypted_metadata: sealed.encrypted_metadata, iv: sealed.iv })).toEqual(META);
    expect(sealed.file).not.toBeNull();
    const back = await openFile({ passphrase: PASS, encrypted_metadata: sealed.encrypted_metadata, file: sealed.file! });
    expect(Array.from(back)).toEqual(Array.from(file));
  });

  it('leaves no plaintext in the stored envelope or the file blob', async () => {
    const file = new TextEncoder().encode('SECRET-FILE-CONTENT-ABC');
    const sealed = await sealDocument({ passphrase: PASS, metadata: META, file });
    const stored = sealed.encrypted_metadata + sealed.iv;
    for (const secret of ['2345 6789 0124', '2345', '1990-05-17', 'MG Road', 'renew early']) expect(stored).not.toContain(secret);
    const blob = Buffer.from(sealed.file!).toString('latin1');
    expect(blob).not.toContain('SECRET-FILE-CONTENT');
  });

  it('writes a version 1 AES-256-GCM / PBKDF2-SHA256 envelope with valid JSON', async () => {
    const sealed = await sealDocument({ passphrase: PASS, metadata: META });
    const env = JSON.parse(sealed.encrypted_metadata);
    expect(env).toMatchObject({ v: 1, alg: 'AES-256-GCM', kdf: { name: 'PBKDF2-SHA256', iterations: PBKDF2_ITERATIONS } });
    expect(fromBase64(env.kdf.salt)).toHaveLength(16);
    expect(fromBase64(sealed.iv)).toHaveLength(12);
    expect(fromBase64(env.wrap.key)).toHaveLength(32 + 16); // DEK plus the GCM tag
    expect(sealed.file).toBeNull();
  });

  it('uses the design PBKDF2 cost of exactly 600,000 iterations', () => {
    expect(PBKDF2_ITERATIONS).toBe(600_000);
  });

  it('uses a fresh salt, key and IVs every time, so identical input never repeats', async () => {
    const a = await sealDocument({ passphrase: PASS, metadata: META });
    const b = await sealDocument({ passphrase: PASS, metadata: META });
    expect(a.encrypted_metadata).not.toBe(b.encrypted_metadata);
    expect(a.iv).not.toBe(b.iv);
    expect(JSON.parse(a.encrypted_metadata).kdf.salt).not.toBe(JSON.parse(b.encrypted_metadata).kdf.salt);
  });

  it('rejects a wrong passphrase with one generic error', async () => {
    const sealed = await sealDocument({ passphrase: PASS, metadata: META, file: new Uint8Array([1, 2, 3]) });
    const args = { encrypted_metadata: sealed.encrypted_metadata, iv: sealed.iv };
    await expect(openMetadata({ passphrase: 'a different passphrase', ...args })).rejects.toBeInstanceOf(VaultDecryptError);
    await expect(openFile({ passphrase: 'a different passphrase', encrypted_metadata: args.encrypted_metadata, file: sealed.file! })).rejects.toBeInstanceOf(VaultDecryptError);
    expect(await checkPassphrase({ passphrase: 'a different passphrase', ...args })).toBe(false);
    expect(await checkPassphrase({ passphrase: PASS, ...args })).toBe(true);
  });

  it('detects tampering with the ciphertext, IV, wrapped key, salt, and file', async () => {
    const sealed = await sealDocument({ passphrase: PASS, metadata: META, file: new Uint8Array(40).fill(7) });
    const env = JSON.parse(sealed.encrypted_metadata);
    const flip = (b64: string): string => {
      const bytes = fromBase64(b64);
      bytes[0] ^= 1;
      return toBase64(bytes);
    };
    const variants: Array<[string, string, string]> = [
      ['ct', JSON.stringify({ ...env, ct: flip(env.ct) }), sealed.iv],
      ['wrapped key', JSON.stringify({ ...env, wrap: { ...env.wrap, key: flip(env.wrap.key) } }), sealed.iv],
      ['salt', JSON.stringify({ ...env, kdf: { ...env.kdf, salt: flip(env.kdf.salt) } }), sealed.iv],
      ['iv', sealed.encrypted_metadata, flip(sealed.iv)],
    ];
    for (const [name, encrypted_metadata, iv] of variants) {
      await expect(openMetadata({ passphrase: PASS, encrypted_metadata, iv }), name).rejects.toBeInstanceOf(VaultDecryptError);
    }
    const damaged = sealed.file!.slice();
    damaged[damaged.length - 1] ^= 1;
    await expect(openFile({ passphrase: PASS, encrypted_metadata: sealed.encrypted_metadata, file: damaged })).rejects.toBeInstanceOf(VaultDecryptError);
    await expect(openFile({ passphrase: PASS, encrypted_metadata: sealed.encrypted_metadata, file: new Uint8Array(5) })).rejects.toBeInstanceOf(VaultDecryptError);
  });

  it('will not accept metadata ciphertext as a file or the other way round (purpose-bound)', async () => {
    const sealed = await sealDocument({ passphrase: PASS, metadata: META, file: new Uint8Array(32).fill(9) });
    const env = JSON.parse(sealed.encrypted_metadata);
    const asFile = new Uint8Array([...fromBase64(sealed.iv), ...fromBase64(env.ct)]);
    await expect(openFile({ passphrase: PASS, encrypted_metadata: sealed.encrypted_metadata, file: asFile })).rejects.toBeInstanceOf(VaultDecryptError);
  });

  it('rejects malformed or unsupported envelopes with the same generic error', async () => {
    const sealed = await sealDocument({ passphrase: PASS, metadata: META });
    const env = JSON.parse(sealed.encrypted_metadata);
    const bad = [
      'not json',
      'null',
      '{}',
      JSON.stringify({ ...env, v: 2 }),
      JSON.stringify({ ...env, alg: 'AES-128-CBC' }),
      JSON.stringify({ ...env, kdf: { ...env.kdf, iterations: 10_000_000 } }), // a DoS lever, refused
      JSON.stringify({ ...env, kdf: { ...env.kdf, iterations: 0 } }),
      JSON.stringify({ ...env, kdf: { ...env.kdf, salt: '***' } }),
    ];
    for (const encrypted_metadata of bad) {
      await expect(openMetadata({ passphrase: PASS, encrypted_metadata, iv: sealed.iv }), encrypted_metadata).rejects.toBeInstanceOf(VaultDecryptError);
    }
    await expect(openMetadata({ passphrase: PASS, encrypted_metadata: sealed.encrypted_metadata, iv: '!!' })).rejects.toBeInstanceOf(VaultDecryptError);
  });

  it('treats equivalent Unicode forms of one passphrase as the same passphrase', async () => {
    const sealed = await sealDocument({ passphrase: 'caf\u00e9 au lait 2024', metadata: META });
    const decomposed = 'cafe\u0301 au lait 2024';
    expect(await openMetadata({ passphrase: decomposed, encrypted_metadata: sealed.encrypted_metadata, iv: sealed.iv })).toEqual(META);
  });
});

describe('passphrase rules', () => {
  it('requires 8 to 256 characters', async () => {
    expect(isAcceptablePassphrase('1234567')).toBe(false);
    expect(isAcceptablePassphrase('12345678')).toBe(true);
    expect(isAcceptablePassphrase('x'.repeat(256))).toBe(true);
    expect(isAcceptablePassphrase('x'.repeat(257))).toBe(false);
    expect(isAcceptablePassphrase(42)).toBe(false);
    expect(isAcceptablePassphrase(undefined)).toBe(false);
    await expect(sealDocument({ passphrase: 'short', metadata: {} })).rejects.toBeInstanceOf(VaultCryptoError);
    await expect(sealDocument({ passphrase: 5 as unknown as string, metadata: {} })).rejects.toBeInstanceOf(VaultCryptoError);
  });

  it('counts characters, not UTF-16 units, so eight emoji are enough', () => {
    expect(isAcceptablePassphrase('🔐'.repeat(8))).toBe(true);
    expect(isAcceptablePassphrase('🔐'.repeat(7))).toBe(false);
  });

  it('checkPassphrase is false (not a throw) for a too-short passphrase', async () => {
    const sealed = await sealDocument({ passphrase: PASS, metadata: META });
    expect(await checkPassphrase({ passphrase: 'abc', encrypted_metadata: sealed.encrypted_metadata, iv: sealed.iv })).toBe(false);
  });

  it('refuses metadata that JSON cannot represent', async () => {
    await expect(sealDocument({ passphrase: PASS, metadata: undefined })).rejects.toBeInstanceOf(VaultCryptoError);
  });
});

describe('base64 helpers', () => {
  it('round-trips bytes, including large buffers, and rejects invalid text', () => {
    const big = new Uint8Array(100_000).map((_, i) => i % 256);
    expect(Array.from(fromBase64(toBase64(big)))).toEqual(Array.from(big));
    expect(() => fromBase64('abc')).toThrow(VaultCryptoError);
    expect(() => fromBase64('ab!d')).toThrow(VaultCryptoError);
    expect(() => fromBase64(5 as unknown as string)).toThrow(VaultCryptoError);
    expect(toBase64(new Uint8Array())).toBe('');
  });
});
