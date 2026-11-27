// Tasks 3.7 and 3.8: ingestFile() with an injected in-memory database (never the singleton),
// temporary vault and inbox folders, stub OCR engines, and no real waiting.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Database } from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_INGEST_BYTES } from '@/lib/config';
import type { OcrEngine } from '@/lib/extraction/ocr';
import { OcrError } from '@/lib/extraction/ocr';
import { ingestFile, type IngestDeps, type IngestInput } from '@/lib/ingest/ingestFile';
import { sha256 } from '@/lib/ingest/hash';
import { fixtureBytes, type FixtureName } from '../../helpers/fixtures';
import { freshDb } from '../../helpers/db';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7, 7]);

let db: Database;
let root: string;
let sleeps: number[];

const vaultDir = (): string => path.join(root, 'vault');
const inboxDir = (): string => path.join(root, 'inbox');
const failedDir = (): string => path.join(inboxDir(), '.failed');
const listDir = (d: string): string[] => (fs.existsSync(d) ? fs.readdirSync(d).sort() : []);
const count = (table: string): number => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

beforeEach(() => {
  db = freshDb();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-ingest-'));
  fs.mkdirSync(inboxDir());
  sleeps = [];
});
afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

function ingest(over: Partial<IngestInput> & { bytes: Buffer }, deps: IngestDeps = {}) {
  return ingestFile({
    filename: 'receipt.txt',
    source: 'upload',
    db,
    ...over,
    deps: {
      vaultDir: vaultDir(),
      inboxDir: inboxDir(),
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      ...deps,
    },
  });
}

const fixture = (n: FixtureName): Buffer => fixtureBytes(n);

function stubOcr(behaviour: (call: number) => string | null | Error) {
  let calls = 0;
  const engine: OcrEngine = {
    async recognize() {
      const r = behaviour(calls++);
      if (r instanceof Error) throw r;
      return r;
    },
  };
  return { engine, calls: () => calls };
}

/** A database whose write transaction fails on demand. Everything else is the real database. */
function failingDb(error: (attempt: number) => Error | null): Database {
  let attempt = 0;
  return new Proxy(db, {
    get(target, prop) {
      if (prop === 'transaction') {
        return (fn: (...a: unknown[]) => unknown) => {
          const real = target.transaction(fn as never);
          const wrapped = (...a: unknown[]) => (real as unknown as (...x: unknown[]) => unknown)(...a);
          wrapped.immediate = (...a: unknown[]) => {
            const err = error(attempt++);
            if (err) throw err;
            return (real as unknown as { immediate: (...x: unknown[]) => unknown }).immediate(...a);
          };
          return wrapped;
        };
      }
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}
const sqliteError = (code: string): Error => Object.assign(new Error(`simulated ${code}`), { code });

describe('created and needs_review', () => {
  it('stores a balanced receipt, its line items, and a vault copy named by hash', async () => {
    const bytes = fixture('restaurant-split');
    const r = await ingest({ bytes, filename: 'dinner.txt' });
    expect(r).toMatchObject({ filename: 'dinner.txt', status: 'created', sha256: sha256(bytes), reasons: [] });
    expect(r.receiptId).toBeGreaterThan(0);

    const row = db.prepare('SELECT * FROM receipts WHERE id = ?').get(r.receiptId) as Record<string, unknown>;
    expect(row).toMatchObject({
      merchant: 'The Copper Kettle',
      purchase_date: '2024-04-06',
      total_minor: 6237,
      currency: 'USD',
      needs_review: 0,
      source: 'upload',
      mime_type: 'text/plain',
      original_filename: 'dinner.txt',
      extraction_method: 'deterministic',
    });
    expect(count('line_items')).toBe(4);
    expect(count('alerts')).toBe(0);

    const stored = path.join(vaultDir(), `${r.sha256}.txt`);
    expect(row.stored_path).toBe(stored);
    expect(fs.readFileSync(stored)).toEqual(bytes);
    expect(listDir(failedDir())).toEqual([]);
  });

  it('stores a receipt with an unreadable total as needs_review, with an alert, and invents nothing', async () => {
    const r = await ingest({ bytes: fixture('edge-unreadable-total') });
    expect(r.status).toBe('needs_review');
    expect(r.reasons).toContain('total_unreadable');
    const row = db.prepare('SELECT * FROM receipts WHERE id = ?').get(r.receiptId) as Record<string, unknown>;
    expect(row).toMatchObject({ total_minor: null, needs_review: 1, confidence: 0, balance_delta_minor: 0 });
    // The purchase date is readable and the document prints no terms, so the two estimated
    // deadline alerts exist as well.
    const types = (db.prepare('SELECT type FROM alerts ORDER BY type').all() as { type: string }[]).map((a) => a.type);
    expect(types).toEqual(['needs_review', 'return_window', 'warranty_expiry']);
  });

  it('keeps source_meta for audit: email headers and how the receipt was extracted', async () => {
    const email = { from: 'shop@example.com', subject: 'Your receipt' };
    const r = await ingest({ bytes: fixture('electronics-warranty'), source: 'email', sourceMeta: { email } });
    const row = db.prepare('SELECT source, source_meta FROM receipts WHERE id = ?').get(r.receiptId) as {
      source: string;
      source_meta: string;
    };
    const meta = JSON.parse(row.source_meta);
    expect(row.source).toBe('email');
    expect(meta.email).toEqual(email);
    expect(meta.extraction).toMatchObject({ template: 'genericPos', tiers: ['deterministic'] });
    expect(meta.extraction.provenance.length).toBeGreaterThan(0);
    // The sender and subject are never used to fill extraction fields.
    expect((db.prepare('SELECT merchant FROM receipts WHERE id = ?').get(r.receiptId) as { merchant: string }).merchant).toBe('BestBuy');
  });

  it('uses the injected database and never opens the singleton', async () => {
    await ingest({ bytes: fixture('edge-jpy') });
    expect((globalThis as { __papertrailDb?: unknown }).__papertrailDb).toBeUndefined();
  });
});

describe('duplicates', () => {
  it('returns duplicate with the existing id, without new rows or a new extraction', async () => {
    const bytes = fixture('electronics-warranty');
    const first = await ingest({ bytes });
    const rowsBefore = [count('receipts'), count('line_items'), count('alerts')];
    const ocr = stubOcr(() => 'should not run');
    const second = await ingest({ bytes }, { extract: { ocr: ocr.engine } });
    expect(second).toMatchObject({ status: 'duplicate', receiptId: first.receiptId, sha256: first.sha256, reasons: [] });
    expect([count('receipts'), count('line_items'), count('alerts')]).toEqual(rowsBefore);
    expect(ocr.calls()).toBe(0);
  });

  it('treats bytes that differ in one character as a separate receipt', async () => {
    const a = fixture('edge-leap-day');
    const b = Buffer.from(a.toString('utf8').replace('$24.99', '$24.98').replace('$24.99', '$24.98'));
    const ra = await ingest({ bytes: a });
    const rb = await ingest({ bytes: b });
    expect(rb.receiptId).not.toBe(ra.receiptId);
    expect(count('receipts')).toBe(2);
  });

  it('handles concurrent ingests of the same bytes: one receipt, one vault file, the rest duplicates', async () => {
    const bytes = fixture('edge-dec31');
    const results = await Promise.all(Array.from({ length: 5 }, () => ingest({ bytes })));
    expect(results.filter((r) => r.status === 'created')).toHaveLength(1);
    const dups = results.filter((r) => r.status === 'duplicate');
    expect(dups).toHaveLength(4);
    const id = results.find((r) => r.status === 'created')!.receiptId;
    for (const d of dups) expect(d.receiptId).toBe(id);
    expect(count('receipts')).toBe(1);
    expect(count('line_items')).toBe(2);
    expect(listDir(vaultDir())).toEqual([`${sha256(bytes)}.txt`]);
  });
});

describe('rejected', () => {
  it('rejects an unsupported type, stores nothing, and does not quarantine', async () => {
    const bytes = Buffer.from([0xff, 0xfe, 0x00, 0x01, 0x02]);
    const r = await ingest({ bytes, filename: 'blob.bin' });
    expect(r).toEqual({ filename: 'blob.bin', status: 'rejected', sha256: sha256(bytes), receiptId: null, reasons: ['unsupported_type'] });
    expect(count('receipts')).toBe(0);
    expect(listDir(vaultDir())).toEqual([]);
    expect(listDir(failedDir())).toEqual([]);
  });

  it('rejects bytes over 10 MB without hashing or touching the database', async () => {
    const r = await ingest({ bytes: Buffer.alloc(MAX_INGEST_BYTES + 1, 0x61) });
    expect(r).toMatchObject({ status: 'rejected', sha256: null, receiptId: null, reasons: ['file_too_large'] });
    expect(count('receipts')).toBe(0);
  });

  it('accepts a file of exactly 10 MB', async () => {
    const bytes = Buffer.alloc(MAX_INGEST_BYTES, 0x61); // a text file with no receipt data in it
    const r = await ingest({ bytes });
    expect(r.status).toBe('needs_review');
  });

  it('rejects an empty file', async () => {
    const r = await ingest({ bytes: Buffer.alloc(0) });
    expect(r).toMatchObject({ status: 'rejected', sha256: null, reasons: ['empty_file'] });
  });
});

describe('failed and quarantined', () => {
  const negativeTotal = Buffer.from('Corner Cafe\nDate: 2024-05-01\nLatte  $3.50\nTotal  -$3.50\n');

  it('quarantines a structural failure with a sidecar, and stores nothing', async () => {
    const r = await ingest({ bytes: negativeTotal, filename: 'refund.txt' }, { now: () => new Date('2024-05-02T08:00:00.000Z') });
    expect(r.status).toBe('failed');
    expect(r.receiptId).toBeNull();
    expect(r.reasons[0]).toContain('total_minor');
    expect(count('receipts')).toBe(0);
    expect(listDir(vaultDir())).toEqual([]);

    const name = `${sha256(negativeTotal).slice(0, 8)}-refund.txt`;
    expect(listDir(failedDir())).toEqual([name, `${name}.error.json`]);
    expect(fs.readFileSync(path.join(failedDir(), name))).toEqual(negativeTotal);
    expect(JSON.parse(fs.readFileSync(path.join(failedDir(), `${name}.error.json`), 'utf8'))).toEqual({
      reason: r.reasons.join('; '),
      stage: 'validate',
      at: '2024-05-02T08:00:00.000Z',
    });
  });

  it('moves a watcher file out of the inbox so the next start does not retry it', async () => {
    const src = path.join(inboxDir(), 'refund.txt');
    fs.writeFileSync(src, negativeTotal);
    const r = await ingest({ bytes: negativeTotal, filename: 'refund.txt', source: 'watcher', sourceMeta: { path: src } });
    expect(r.status).toBe('failed');
    expect(fs.existsSync(src)).toBe(false);
    expect(listDir(failedDir())).toHaveLength(2);
  });

  it('does not delete a watcher file when it is not failing', async () => {
    const src = path.join(inboxDir(), 'ok.txt');
    fs.writeFileSync(src, fixture('edge-jpy'));
    await ingest({ bytes: fixture('edge-jpy'), filename: 'ok.txt', source: 'watcher', sourceMeta: { path: src } });
    expect(fs.existsSync(src)).toBe(true);
  });

  it('never throws when quarantine itself fails, and reports it', async () => {
    fs.writeFileSync(path.join(inboxDir(), '.failed'), 'a file where the folder should be');
    const r = await ingest({ bytes: negativeTotal });
    expect(r.status).toBe('failed');
    expect(r.reasons.some((x) => x.startsWith('quarantine_failed:'))).toBe(true);
  });
});

describe('OCR fallback and retries', () => {
  it('reads an image through the OCR stub and stores a PNG vault copy', async () => {
    const ocr = stubOcr(() => fixture('edge-european-comma').toString('utf8'));
    const r = await ingest({ bytes: PNG, filename: 'scan.png' }, { extract: { ocr: ocr.engine, vision: null } });
    expect(r.status).toBe('created');
    const row = db.prepare('SELECT * FROM receipts WHERE id = ?').get(r.receiptId) as Record<string, unknown>;
    expect(row).toMatchObject({
      extraction_method: 'ocr',
      mime_type: 'image/png',
      currency: 'EUR',
      total_minor: 156949,
      stored_path: path.join(vaultDir(), `${r.sha256}.png`),
    });
    expect(fs.readFileSync(row.stored_path as string)).toEqual(PNG);
  });

  it('retries a worker crash twice, waiting 500 ms and then 1500 ms, and succeeds on the third try', async () => {
    const ocr = stubOcr((n) => (n < 2 ? new OcrError('OCR failed: worker crashed') : fixture('edge-jpy').toString('utf8')));
    const r = await ingest({ bytes: PNG }, { extract: { ocr: ocr.engine, vision: null } });
    expect(r.status).toBe('created');
    expect(ocr.calls()).toBe(3);
    expect(sleeps).toEqual([500, 1500]);
  });

  it('quarantines after the retries are used up', async () => {
    const ocr = stubOcr(() => new OcrError('OCR failed: worker crashed'));
    const r = await ingest({ bytes: PNG, filename: 'scan.png' }, { extract: { ocr: ocr.engine, vision: null } });
    expect(r.status).toBe('failed');
    expect(r.reasons).toEqual(['ocr_failed: OCR failed: worker crashed']);
    expect(ocr.calls()).toBe(3);
    expect(sleeps).toEqual([500, 1500]);
    const sidecar = listDir(failedDir()).find((f) => f.endsWith('.error.json'))!;
    expect(JSON.parse(fs.readFileSync(path.join(failedDir(), sidecar), 'utf8'))).toMatchObject({ stage: 'ocr' });
    expect(count('receipts')).toBe(0);
  });

  it('does not retry a document that cannot be read', async () => {
    const ocr = stubOcr(() => new OcrError('cannot rasterize PDF: corrupt', { transient: false }));
    const r = await ingest({ bytes: PNG }, { extract: { ocr: ocr.engine, vision: null } });
    expect(r.status).toBe('failed');
    expect(ocr.calls()).toBe(1);
    expect(sleeps).toEqual([]);
  });

  it('turns an unexpected extraction exception into failed instead of throwing', async () => {
    const ocr: OcrEngine = {
      async recognize() {
        throw new TypeError('boom');
      },
    };
    // A plain TypeError from the engine is still reported as an OCR failure by extract().
    const r = await ingest({ bytes: PNG }, { extract: { ocr, vision: null }, retryDelaysMs: [] });
    expect(r.status).toBe('failed');
    expect(r.reasons[0]).toContain('boom');
  });
});

describe('persistence failures and the vault copy', () => {
  it('removes the vault copy and quarantines when the transaction hits a constraint failure', async () => {
    const bytes = fixture('edge-leap-day');
    const r = await ingest({ bytes, db: failingDb(() => sqliteError('SQLITE_CONSTRAINT_CHECK')) });
    expect(r.status).toBe('failed');
    expect(r.reasons[0]).toContain('persist_failed');
    expect(listDir(vaultDir())).toEqual([]);
    expect(listDir(failedDir())).toHaveLength(2);
    expect(count('receipts')).toBe(0);
  });

  it('retries SQLITE_BUSY with 500 ms and 1500 ms backoff and keeps the vault copy on success', async () => {
    const bytes = fixture('edge-leap-day');
    const r = await ingest({ bytes, db: failingDb((n) => (n < 2 ? sqliteError('SQLITE_BUSY') : null)) });
    expect(r.status).toBe('created');
    expect(sleeps).toEqual([500, 1500]);
    expect(listDir(vaultDir())).toEqual([`${sha256(bytes)}.txt`]);
  });

  it('gives up on a database that stays locked: failed, quarantined, and no vault copy', async () => {
    const r = await ingest({ bytes: fixture('edge-leap-day'), db: failingDb(() => sqliteError('SQLITE_BUSY')) });
    expect(r.status).toBe('failed');
    expect(sleeps).toEqual([500, 1500]);
    expect(listDir(vaultDir())).toEqual([]);
    expect(listDir(failedDir())).toHaveLength(2);
  });

  it('throws on an error that is not bad input, after removing the vault copy', async () => {
    await expect(ingest({ bytes: fixture('edge-leap-day'), db: failingDb(() => new Error('programmer error')) })).rejects.toThrow(
      'programmer error',
    );
    expect(listDir(vaultDir())).toEqual([]);
    expect(listDir(failedDir())).toEqual([]);
  });

  it('does not remove a vault file that another receipt already uses', async () => {
    const bytes = fixture('edge-leap-day');
    const first = await ingest({ bytes });
    // Same bytes again would be a duplicate at the fast path, so call persist-level failure through a new db handle
    // that has the row: the file must stay because a receipt refers to it.
    const again = await ingest({ bytes, db: failingDb(() => sqliteError('SQLITE_CONSTRAINT_CHECK')) });
    expect(again.status).toBe('duplicate');
    expect(again.receiptId).toBe(first.receiptId);
    expect(listDir(vaultDir())).toEqual([`${sha256(bytes)}.txt`]);
  });

  it('skips the vault write entirely for a duplicate found on the fast path', async () => {
    const bytes = fixture('edge-leap-day');
    await ingest({ bytes });
    fs.rmSync(vaultDir(), { recursive: true });
    await ingest({ bytes });
    expect(fs.existsSync(vaultDir())).toBe(false);
  });
});
