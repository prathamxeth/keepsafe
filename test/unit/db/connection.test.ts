import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { createDb } from '@/lib/db/connection';
import { migrate } from '@/lib/db/migrate';

const SHA = 'a'.repeat(64);
const tmpDirs: string[] = [];

function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'papertrail-db-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** Inserts a receipt; `over` replaces default column values. Returns the row id. */
function insertReceipt(db: Database.Database, over: Record<string, unknown> = {}): number {
  const row: Record<string, unknown> = {
    file_sha256: SHA,
    original_filename: 'r.txt',
    stored_path: 'data/vault/x.txt',
    mime_type: 'text/plain',
    source: 'upload',
    merchant: 'Shop',
    purchase_date: '2024-01-02',
    currency: 'USD',
    minor_unit_exponent: 2,
    total_minor: 1000,
    extraction_method: 'deterministic',
    confidence: 100,
    ...over,
  };
  const cols = Object.keys(row);
  const sql = `INSERT INTO receipts (${cols.join(',')}) VALUES (${cols.map((c) => '@' + c).join(',')})`;
  return Number(db.prepare(sql).run(row).lastInsertRowid);
}

describe('createDb', () => {
  it('creates the schema in :memory: with user_version 5 and no rows', () => {
    const db = createDb(':memory:');
    expect(db.pragma('user_version', { simple: true })).toBe(5);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.pragma('busy_timeout', { simple: true })).toBe(5000);
    expect(db.pragma('synchronous', { simple: true })).toBe(1); // NORMAL
    const names = db
      .prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((r) => (r as { name: string }).name)
      .sort();
    expect(names).toEqual(['alerts', 'line_items', 'personal_documents', 'receipts', 'v_receipt_balance', 'vault_envelopes']);
    expect(db.prepare('SELECT COUNT(*) AS n FROM receipts').get()).toEqual({ n: 0 });
    db.close();
  });

  it('uses WAL for a file database, creating the parent folder', () => {
    const file = path.join(tmp(), 'nested', 'p.db');
    const db = createDb(file);
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    db.close();
    // Reopening applies no migration and keeps the version.
    const again = createDb(file);
    expect(again.pragma('user_version', { simple: true })).toBe(5);
    again.close();
  });
});

describe('migrate', () => {
  it('is idempotent', () => {
    const db = createDb(':memory:');
    expect(migrate(db)).toBe(5);
    expect(migrate(db)).toBe(5);
    db.close();
  });

  it('applies pending files in order and rolls everything back when one fails', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, '0001_a.sql'), 'CREATE TABLE a (x INTEGER);');
    fs.writeFileSync(path.join(dir, '0002_b.sql'), 'CREATE TABLE b (x INTEGER); CREATE TABLE a (x INTEGER);');
    const db = new Database(':memory:');
    expect(() => migrate(db, dir)).toThrow();
    expect(db.pragma('user_version', { simple: true })).toBe(0);
    expect(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN ('a','b')").get()).toEqual({ n: 0 });

    fs.writeFileSync(path.join(dir, '0002_b.sql'), 'CREATE TABLE b (x INTEGER);');
    expect(migrate(db, dir)).toBe(2);
    expect(db.pragma('user_version', { simple: true })).toBe(2);
    db.close();
  });

  it('rejects a version gap and a database newer than the migrations', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, '0002_b.sql'), 'CREATE TABLE b (x INTEGER);');
    const db = new Database(':memory:');
    expect(() => migrate(db, dir)).toThrow(/Expected 1/);
    db.pragma('user_version = 5');
    fs.rmSync(path.join(dir, '0002_b.sql'));
    fs.writeFileSync(path.join(dir, '0001_a.sql'), 'CREATE TABLE a (x INTEGER);');
    expect(() => migrate(db, dir)).toThrow(/newer/);
    db.close();
  });
});

describe('0001_init.sql against real SQLite', () => {
  it('accepts a balanced receipt and reports matching deltas in the view', () => {
    const db = createDb(':memory:');
    const id = insertReceipt(db, { tax_minor: 100, total_minor: 1100 });
    db.prepare('INSERT INTO line_items (receipt_id, position, description, amount_minor) VALUES (?,?,?,?)').run(id, 0, 'Item', 1000);
    expect(db.prepare('SELECT * FROM v_receipt_balance').all()).toEqual([
      { id, computed_delta_minor: 0, stored_delta_minor: 0 },
    ]);
    db.close();
  });

  it('view shows the real delta for an imbalance and skips null-total rows', () => {
    const db = createDb(':memory:');
    const id = insertReceipt(db, { total_minor: 1005, balance_delta_minor: 5, needs_review: 1 });
    db.prepare('INSERT INTO line_items (receipt_id, position, description, amount_minor) VALUES (?,?,?,?)').run(id, 0, 'Item', 1000);
    insertReceipt(db, {
      file_sha256: 'b'.repeat(64),
      total_minor: null,
      needs_review: 1,
      confidence: 0,
      balance_delta_minor: 0,
    });
    expect(db.prepare('SELECT * FROM v_receipt_balance').all()).toEqual([
      { id, computed_delta_minor: 5, stored_delta_minor: 5 },
    ]);
    db.close();
  });

  it.each([
    ['float amount_minor', () => ({ total_minor: 12.5 })],
    ['impossible date', () => ({ purchase_date: '2023-02-30' })],
    ['unflagged delta of 2', () => ({ balance_delta_minor: 2 })],
    ['null total, unflagged', () => ({ total_minor: null, needs_review: 0, confidence: 0 })],
    ['null total, confidence > 0', () => ({ total_minor: null, needs_review: 1, confidence: 10 })],
    ['null total, delta <> 0', () => ({ total_minor: null, needs_review: 1, confidence: 0, balance_delta_minor: 1 })],
    ['currency without exponent', () => ({ minor_unit_exponent: null })],
    ['bad sha256', () => ({ file_sha256: 'A'.repeat(64) })],
  ])('rejects %s', (_name, over) => {
    const db = createDb(':memory:');
    expect(() => insertReceipt(db, over())).toThrow(/CHECK constraint failed/);
    db.close();
  });

  it('accepts a flagged null-total receipt and a flagged delta of 2', () => {
    const db = createDb(':memory:');
    insertReceipt(db, { total_minor: null, needs_review: 1, confidence: 0, balance_delta_minor: 0 });
    insertReceipt(db, { file_sha256: 'c'.repeat(64), needs_review: 1, balance_delta_minor: 2 });
    db.close();
  });

  it('rejects a float line-item amount', () => {
    const db = createDb(':memory:');
    const id = insertReceipt(db);
    expect(() =>
      db.prepare('INSERT INTO line_items (receipt_id, position, description, amount_minor) VALUES (?,?,?,?)').run(id, 0, 'Item', 1.5),
    ).toThrow(/CHECK constraint failed/);
    db.close();
  });
});
