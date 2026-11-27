import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { quarantine, safeFilename } from '@/lib/ingest/quarantine';

let inbox: string;
beforeEach(() => {
  inbox = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-inbox-'));
});
afterEach(() => {
  fs.rmSync(inbox, { recursive: true, force: true });
});

const sha = 'abcdef0123456789'.repeat(4);
const bytes = Buffer.from('bad receipt');
const now = () => new Date('2024-05-01T10:00:00.000Z');

describe('safeFilename', () => {
  it.each([
    ['receipt.pdf', 'receipt.pdf'],
    ['../../etc/passwd', 'passwd'],
    ['C:\\Users\\me\\scan.png', 'scan.png'],
    ['a/b/c.jpg', 'c.jpg'],
    ['.hidden', '_hidden'],
    ['..', '_'],
    ['', 'unnamed'],
    ['/', 'unnamed'],
    ['bad\u0000name\n.pdf', 'badname.pdf'],
    ['we<ird>:*?.pdf', 'we_ird____.pdf'],
    ['café 日本 (1).pdf', 'café 日本 (1).pdf'],
  ])('%j becomes %j', (input, expected) => {
    expect(safeFilename(input)).toBe(expected);
  });

  it('shortens a long name and keeps the extension', () => {
    const out = safeFilename(`${'x'.repeat(300)}.pdf`);
    expect(out.length).toBeLessThanOrEqual(120);
    expect(out.endsWith('.pdf')).toBe(true);
  });
});

describe('quarantine', () => {
  it('writes the bytes to .failed/<sha8>-<filename> with an error.json sidecar', () => {
    const r = quarantine({ bytes, sha256: sha, filename: 'bad.pdf', reason: 'total_minor: negative', stage: 'validate', inboxDir: inbox, now });
    expect(r.path).toBe(path.join(inbox, '.failed', 'abcdef01-bad.pdf'));
    expect(r.moved).toBe(false);
    expect(fs.readFileSync(r.path)).toEqual(bytes);
    expect(r.sidecarPath).toBe(`${r.path}.error.json`);
    expect(JSON.parse(fs.readFileSync(r.sidecarPath, 'utf8'))).toEqual({
      reason: 'total_minor: negative',
      stage: 'validate',
      at: '2024-05-01T10:00:00.000Z',
    });
  });

  it('cannot be steered out of .failed by the filename', () => {
    const r = quarantine({ bytes, sha256: sha, filename: '../../../evil.pdf', reason: 'r', stage: 's', inboxDir: inbox });
    expect(path.dirname(r.path)).toBe(path.join(inbox, '.failed'));
    expect(path.basename(r.path)).toBe('abcdef01-evil.pdf');
  });

  it('moves the original file when it is inside the inbox', () => {
    const src = path.join(inbox, 'scan.png');
    fs.writeFileSync(src, bytes);
    const r = quarantine({ bytes, sha256: sha, filename: 'scan.png', reason: 'r', stage: 'extract', inboxDir: inbox, sourcePath: src });
    expect(r.moved).toBe(true);
    expect(fs.existsSync(src)).toBe(false);
    expect(fs.readFileSync(r.path)).toEqual(bytes);
  });

  it('never moves a file from outside the inbox, and writes the bytes instead', () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-outside-'));
    try {
      const src = path.join(outside, 'precious.txt');
      fs.writeFileSync(src, 'keep me');
      const r = quarantine({ bytes, sha256: sha, filename: 'x.txt', reason: 'r', stage: 's', inboxDir: inbox, sourcePath: src });
      expect(r.moved).toBe(false);
      expect(fs.readFileSync(src, 'utf8')).toBe('keep me');
      expect(fs.readFileSync(r.path)).toEqual(bytes);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('writes the bytes when the source file is already gone', () => {
    const r = quarantine({
      bytes, sha256: sha, filename: 'gone.txt', reason: 'r', stage: 's', inboxDir: inbox,
      sourcePath: path.join(inbox, 'gone.txt'),
    });
    expect(r.moved).toBe(false);
    expect(fs.readFileSync(r.path)).toEqual(bytes);
  });

  it('does not move a file that is already in .failed', () => {
    fs.mkdirSync(path.join(inbox, '.failed'));
    const src = path.join(inbox, '.failed', 'old.txt');
    fs.writeFileSync(src, 'old');
    const r = quarantine({ bytes, sha256: sha, filename: 'old.txt', reason: 'r', stage: 's', inboxDir: inbox, sourcePath: src });
    expect(r.moved).toBe(false);
    expect(fs.readFileSync(src, 'utf8')).toBe('old');
  });
});
