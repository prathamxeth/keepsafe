// Tasks 6.7 and 6.8: the first-launch seed. seedVault() runs on freshDb() handles with a temporary
// vault folder. The getDb() tests point the singleton at temporary paths before importing it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Database } from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb } from '@/lib/db/connection';
import { seedVault } from '@/lib/db/seed';
import { SEED_DOCUMENTS } from '@/lib/db/seedDocuments';
import { extract, extractText } from '@/lib/extraction/extract';
import { normalizeTextDocument } from '@/lib/extraction/normalizeText';
import { sha256 } from '@/lib/ingest/hash';
import { fixtureBytes } from '../helpers/fixtures';
import { freshDb } from '../helpers/db';
import { persistBill } from '../helpers/series';

let db: Database;
let root: string;
let vaultDir: string;

beforeEach(() => {
  db = freshDb();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-seed-'));
  vaultDir = path.join(root, 'vault');
});
afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const count = (d: Database, table: string, where = '1', ...args: unknown[]): number =>
  (d.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...args) as { n: number }).n;
const row = (id: number): Record<string, unknown> => db.prepare('SELECT * FROM receipts WHERE id = ?').get(id) as Record<string, unknown>;
const vaultFiles = (): string[] => (fs.existsSync(vaultDir) ? fs.readdirSync(vaultDir).sort() : []);
const seed = (d: Database = db) => seedVault(d, { vaultDir });

describe('seed documents', () => {
  it('are byte-for-byte the fixture files, in insert order', () => {
    expect(SEED_DOCUMENTS.map((d) => d.name)).toEqual(['electronics-warranty', 'restaurant-split', 'streaming-earlier', 'streaming-latest']);
    for (const d of SEED_DOCUMENTS) expect(Buffer.from(d.text, 'utf8').equals(fixtureBytes(d.name)), d.name).toBe(true);
  });

  it('take the same path as a real ingest: the synchronous extraction equals extract()', async () => {
    for (const d of SEED_DOCUMENTS) {
      const bytes = Buffer.from(d.text, 'utf8');
      expect(extractText(normalizeTextDocument(bytes, 'text'), 'text'), d.name).toEqual(await extract(bytes, { vision: null }));
    }
  });
});

describe('seedVault on an empty database', () => {
  it('inserts the four documents in order, with source seed, the fixture hashes, and vault copies', () => {
    const result = seed();
    expect(result.seeded).toBe(true);
    expect(count(db, 'receipts')).toBe(4);
    const rows = db.prepare('SELECT id, source, file_sha256, original_filename, stored_path, mime_type FROM receipts ORDER BY id').all() as {
      id: number;
      source: string;
      file_sha256: string;
      original_filename: string;
      stored_path: string;
      mime_type: string;
    }[];
    expect(rows.map((r) => r.id)).toEqual(result.receiptIds);
    rows.forEach((r, i) => {
      const name = SEED_DOCUMENTS[i].name;
      const sha = sha256(fixtureBytes(name));
      expect(r).toEqual({
        id: r.id,
        source: 'seed',
        file_sha256: sha,
        original_filename: `${name}.txt`,
        stored_path: path.join(vaultDir, `${sha}.txt`),
        mime_type: 'text/plain',
      });
      expect(fs.readFileSync(r.stored_path).equals(fixtureBytes(name))).toBe(true);
    });
  });

  it('covers the three steering scenarios, every row validated and unflagged', () => {
    const [electronics, restaurant, earlier, latest] = seed().receiptIds;
    for (const id of [electronics, restaurant, earlier, latest]) {
      expect(row(id)).toMatchObject({ needs_review: 0, confidence: 100, balance_delta_minor: 0, review_reasons: '[]' });
    }
    // Electronics: the printed 1-year warranty is not an estimate; the unprinted return window is.
    expect(row(electronics)).toMatchObject({
      merchant: 'BestBuy',
      total_minor: 34999,
      warranty_days: 365,
      warranty_is_estimated: 0,
      warranty_expires_on: '2025-03-14',
      return_window_is_estimated: 1,
      return_deadline: '2024-04-13',
    });
    // Restaurant split bill: tax and tip read, no return window or warranty.
    expect(row(restaurant)).toMatchObject({
      merchant: 'The Copper Kettle',
      tax_minor: 396,
      tip_minor: 891,
      total_minor: 6237,
      return_deadline: null,
      warranty_expires_on: null,
    });
    expect(count(db, 'line_items', 'receipt_id = ?', restaurant)).toBe(4);
    expect(count(db, 'alerts', 'receipt_id = ?', restaurant)).toBe(0);
  });

  it('the earlier streaming invoice is not recurring and has no alert', () => {
    const [, , earlier] = seed().receiptIds;
    expect(row(earlier)).toMatchObject({
      merchant: 'StreamFlix, Inc.',
      purchase_date: '2024-02-15',
      total_minor: 1549,
      is_recurring: 0,
      price_hike_detected: 0,
      price_hike_delta_minor: null,
    });
    expect(count(db, 'alerts', 'receipt_id = ?', earlier)).toBe(0);
  });

  it('the later streaming invoice is recurring, flagged, and has exactly one price_hike alert of 1799 - 1549 = 250', () => {
    const [, , earlier, latest] = seed().receiptIds;
    expect(row(latest)).toMatchObject({
      purchase_date: '2024-03-16',
      total_minor: 1799,
      is_recurring: 1,
      price_hike_detected: 1,
      price_hike_delta_minor: 1799 - 1549,
    });
    expect(db.prepare("SELECT receipt_id, delta_minor, related_receipt_id, severity, message FROM alerts WHERE type = 'price_hike'").all()).toEqual([
      {
        receipt_id: latest,
        delta_minor: 250,
        related_receipt_id: earlier,
        severity: 'warning',
        message: 'StreamFlix, Inc.: USD 15.49 -> USD 17.99 (+USD 2.50, +16.1%)',
      },
    ]);
    expect(count(db, 'alerts', 'receipt_id = ?', latest)).toBe(1);
  });

  it('running the seed again adds nothing', () => {
    seed();
    const snapshot = () => ({
      receipts: count(db, 'receipts'),
      items: count(db, 'line_items'),
      alerts: count(db, 'alerts'),
      files: vaultFiles(),
    });
    const before = snapshot();
    expect(seed()).toEqual({ seeded: false, receiptIds: [] });
    expect(seed()).toEqual({ seeded: false, receiptIds: [] });
    expect(snapshot()).toEqual(before);
  });
});

describe('when the vault already has receipts', () => {
  it('does nothing and writes no vault files', () => {
    persistBill(db, { date: '2024-01-01', total: 100 });
    expect(seed()).toEqual({ seeded: false, receiptIds: [] });
    expect(count(db, 'receipts')).toBe(1);
    expect(fs.existsSync(vaultDir)).toBe(false);
  });

  it('checks again under the write lock, and removes its own vault copies when another writer got there first', () => {
    persistBill(db, { date: '2024-01-01', total: 100 }); // the receipt another writer stored
    // The first emptiness check (outside the lock) is made to miss that row.
    let fooled = false;
    const racing = new Proxy(db, {
      get(target, prop) {
        if (prop === 'prepare') {
          return (sql: string) => {
            if (!fooled && sql.includes('SELECT 1 FROM receipts')) {
              fooled = true;
              return { get: () => undefined };
            }
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as Database;
    expect(seedVault(racing, { vaultDir })).toEqual({ seeded: false, receiptIds: [] });
    expect(fooled).toBe(true);
    expect(count(db, 'receipts')).toBe(1);
    expect(vaultFiles()).toEqual([]);
  });
});

describe('a failure is all or nothing', () => {
  it('a failing insert rolls back every row and removes the vault copies, and the seed can run again', () => {
    db.exec(`CREATE TRIGGER fail_third_seed BEFORE INSERT ON receipts
             WHEN (SELECT COUNT(*) FROM receipts) >= 2
             BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;`);
    expect(() => seed()).toThrow('simulated failure');
    expect([count(db, 'receipts'), count(db, 'line_items'), count(db, 'alerts')]).toEqual([0, 0, 0]);
    expect(vaultFiles()).toEqual([]);

    db.exec('DROP TRIGGER fail_third_seed');
    expect(seed().seeded).toBe(true);
    expect(count(db, 'receipts')).toBe(4);
  });
});

describe('getDb() seeds on first connection only', () => {
  const globals = globalThis as { __papertrailDb?: Database };
  let dbPath: string;

  async function loadGetDb() {
    vi.stubEnv('PAPERTRAIL_DEMO_MODE', 'true');
    vi.stubEnv('PAPERTRAIL_DB_PATH', dbPath);
    vi.stubEnv('PAPERTRAIL_VAULT_DIR', vaultDir);
    vi.stubEnv('INBOX_DIR', path.join(root, 'inbox'));
    vi.resetModules();
    return (await import('@/lib/db/connection')).getDb;
  }
  /** A process restart: the singleton is closed and forgotten. */
  function restart(): void {
    globals.__papertrailDb?.close();
    delete globals.__papertrailDb;
  }

  beforeEach(() => {
    dbPath = path.join(root, 'db', 'papertrail.db');
  });
  afterEach(() => {
    restart();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('seeds an empty database once, and a restart adds nothing', async () => {
    const getDb = await loadGetDb();
    const first = getDb();
    expect(count(first, 'receipts', "source = 'seed'")).toBe(4);
    expect(getDb()).toBe(first);

    restart();
    const second = (await loadGetDb())();
    expect(second).not.toBe(first);
    expect(count(second, 'receipts')).toBe(4);
    expect(count(second, 'alerts', "type = 'price_hike'")).toBe(1);
  });

  it('does not seed a database that already has receipts', async () => {
    const existing = createDb(dbPath);
    persistBill(existing, { date: '2024-01-01', total: 100 });
    existing.close();
    const getDb = await loadGetDb();
    expect(count(getDb(), 'receipts')).toBe(1);
    expect(fs.existsSync(vaultDir)).toBe(false);
  });

  it('logs a failed seed, still returns a working handle with no partial rows, and seeds on the next start', async () => {
    const prepared = createDb(dbPath);
    prepared.exec(`CREATE TRIGGER fail_seed BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;`);
    prepared.close();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const handle = (await loadGetDb())();
    expect(count(handle, 'receipts')).toBe(0);
    expect(errors).toHaveBeenCalledWith('[papertrail] seeding the sample receipts failed:', expect.any(Error));
    expect(vaultFiles()).toEqual([]);

    handle.exec('DROP TRIGGER fail_seed');
    restart();
    expect(count((await loadGetDb())(), 'receipts')).toBe(4);
  });

  it('createDb() never seeds', () => {
    const plain = createDb(dbPath);
    try {
      expect(count(plain, 'receipts')).toBe(0);
    } finally {
      plain.close();
    }
    expect(fs.existsSync(vaultDir)).toBe(false);
  });
});
