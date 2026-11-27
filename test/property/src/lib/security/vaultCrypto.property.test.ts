// Feature: personal-vault, Property: encryption round trip and tamper detection
// Each run derives a PBKDF2 key at 100,000 iterations (~50 ms), so these properties set their own
// run counts instead of the global FC_RUNS. The cheap byte-level properties use the global value.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  VaultDecryptError,
  fromBase64,
  openFile,
  openMetadata,
  sealDocument,
  toBase64,
} from '@/lib/security/vaultCrypto';

const passphrase = fc.string({ minLength: 8, maxLength: 40 }).filter((s) => [...s.normalize('NFKC')].length >= 8);
const json = fc.jsonValue({ maxDepth: 3 }).map((v) => (v === undefined ? null : v));
const bytes = fc.uint8Array({ minLength: 0, maxLength: 2048 });

describe('vaultCrypto properties', () => {
  it('base64 round-trips any bytes', () => {
    fc.assert(fc.property(fc.uint8Array({ maxLength: 5000 }), (b) => Array.from(fromBase64(toBase64(b))).join() === Array.from(b).join()));
  });

  it('open(seal(x)) returns x for any passphrase, metadata and file', async () => {
    await fc.assert(
      fc.asyncProperty(passphrase, json, bytes, async (pass, metadata, file) => {
        const sealed = await sealDocument({ passphrase: pass, metadata, file });
        const meta = await openMetadata({ passphrase: pass, encrypted_metadata: sealed.encrypted_metadata, iv: sealed.iv });
        expect(meta).toEqual(JSON.parse(JSON.stringify(metadata)));
        const back = await openFile({ passphrase: pass, encrypted_metadata: sealed.encrypted_metadata, file: sealed.file! });
        expect(Array.from(back)).toEqual(Array.from(file));
      }),
      { numRuns: 12 },
    );
  });

  it('a different passphrase never opens a record', async () => {
    await fc.assert(
      fc.asyncProperty(passphrase, passphrase, json, async (a, b, metadata) => {
        fc.pre(a.normalize('NFKC') !== b.normalize('NFKC'));
        const sealed = await sealDocument({ passphrase: a, metadata });
        await expect(openMetadata({ passphrase: b, encrypted_metadata: sealed.encrypted_metadata, iv: sealed.iv })).rejects.toBeInstanceOf(VaultDecryptError);
      }),
      { numRuns: 8 },
    );
  });

  it('flipping any single bit of the file ciphertext is detected', async () => {
    const pass = 'a fixed test passphrase';
    // Seal once; the property varies the position and bit that is flipped (cheap: one derivation per open).
    const file = new Uint8Array(64).map((_, i) => (i * 7) % 256);
    const sealed = await sealDocument({ passphrase: pass, metadata: {}, file });
    await fc.assert(
      fc.asyncProperty(fc.nat(sealed.file!.length - 1), fc.integer({ min: 0, max: 7 }), async (index, bit) => {
        const damaged = sealed.file!.slice();
        damaged[index] ^= 1 << bit;
        await expect(openFile({ passphrase: pass, encrypted_metadata: sealed.encrypted_metadata, file: damaged })).rejects.toBeInstanceOf(VaultDecryptError);
      }),
      { numRuns: 10 },
    );
  });

  it('the stored envelope and file never contain a long secret string from the input', async () => {
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[A-Za-z0-9]{12,24}$/), async (secret) => {
        const sealed = await sealDocument({ passphrase: 'another test passphrase', metadata: { id: secret }, file: new TextEncoder().encode(secret) });
        expect(sealed.encrypted_metadata).not.toContain(secret);
        expect(Buffer.from(sealed.file!).toString('latin1')).not.toContain(secret);
      }),
      { numRuns: 8 },
    );
  });
});
