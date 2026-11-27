import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '@/lib/ingest/hash';
import { docInfo, removeFromVault, storeInVault, vaultPath } from '@/lib/ingest/vault';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-vault-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const bytes = Buffer.from('hello receipt');
const sha = sha256(bytes);

describe('vaultPath and docInfo', () => {
  it('names the file <sha256>.<ext>', () => {
    expect(vaultPath(sha, 'pdf', 'data/vault')).toBe(path.join('data/vault', `${sha}.pdf`));
  });

  it('rejects anything but a lowercase hex SHA-256', () => {
    expect(() => vaultPath('../../x', 'pdf', dir)).toThrow(RangeError);
    expect(() => vaultPath(sha.toUpperCase(), 'pdf', dir)).toThrow(RangeError);
    expect(() => vaultPath(sha.slice(1), 'pdf', dir)).toThrow(RangeError);
  });

  it('derives extension and MIME type from the detected type', () => {
    expect(docInfo('jpeg')).toEqual({ ext: 'jpg', mime: 'image/jpeg' });
    expect(docInfo('text')).toEqual({ ext: 'txt', mime: 'text/plain' });
    expect(docInfo('pdf').mime).toBe('application/pdf');
  });
});

describe('storeInVault', () => {
  it('writes the bytes and creates missing directories', () => {
    const nested = path.join(dir, 'a', 'b');
    const entry = storeInVault(bytes, sha, 'txt', nested);
    expect(entry).toEqual({ path: path.join(nested, `${sha}.txt`), created: true });
    expect(fs.readFileSync(entry.path)).toEqual(bytes);
  });

  it('reports created: false when the same bytes are already stored, and leaves the file alone', () => {
    storeInVault(bytes, sha, 'txt', dir);
    const again = storeInVault(bytes, sha, 'txt', dir);
    expect(again.created).toBe(false);
    expect(fs.readFileSync(again.path)).toEqual(bytes);
  });

  it('leaves no temporary files behind', () => {
    storeInVault(bytes, sha, 'txt', dir);
    storeInVault(bytes, sha, 'txt', dir);
    expect(fs.readdirSync(dir)).toEqual([`${sha}.txt`]);
  });

  it('lets exactly one of several concurrent stores of the same bytes create the file', async () => {
    const entries = await Promise.all(Array.from({ length: 6 }, async () => storeInVault(bytes, sha, 'txt', dir)));
    expect(entries.filter((e) => e.created)).toHaveLength(1);
    expect(fs.readdirSync(dir)).toEqual([`${sha}.txt`]);
  });
});

describe('removeFromVault', () => {
  it('removes a file once, and a missing file is not an error', () => {
    const { path: p } = storeInVault(bytes, sha, 'txt', dir);
    expect(removeFromVault(p)).toBe(true);
    expect(fs.existsSync(p)).toBe(false);
    expect(removeFromVault(p)).toBe(false);
  });
});
