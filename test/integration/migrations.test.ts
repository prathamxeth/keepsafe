import type { Database } from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from '../helpers/db';

// The CHECK constraints (float amounts, impossible dates, unflagged deltas, the
// null-total rule) are covered against real SQLite in test/unit/db/connection.test.ts.
// This file covers the relational constraints on a database from freshDb().

let db: Database;

beforeEach(() => {
  db = freshDb();
});

afterEach(() => {
  db.close();
});

let counter = 0;

function insertReceipt(over: Record<string, unknown> = {}): number {
  counter += 1;
  const row: Record<string, unknown> = {
    file_sha256: counter.toString(16).padStart(64, '0'),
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

function insertItem(receiptId: number, position: number, amount = 500): void {
  db.prepare(
    'INSERT INTO line_items (receipt_id, position, description, amount_minor) VALUES (?,?,?,?)',
  ).run(receiptId, position, `Item ${position}`, amount);
}

function insertAlert(receiptId: number, type: string, extra: { related?: number } = {}): void {
  db.prepare(
    'INSERT INTO alerts (receipt_id, type, message, related_receipt_id) VALUES (?,?,?,?)',
  ).run(receiptId, type, `${type} alert`, extra.related ?? null);
}

function count(table: string, where = '1=1', ...params: unknown[]): number {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...params) as { n: number };
  return row.n;
}

describe('freshDb()', () => {
  it('returns a migrated, unseeded database with foreign keys on', () => {
    expect(db.pragma('user_version', { simple: true })).toBe(3);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(count('receipts')).toBe(0);
    expect(count('line_items')).toBe(0);
    expect(count('alerts')).toBe(0);
  });

  it('returns an independent database on every call', () => {
    insertReceipt();
    const other = freshDb();
    try {
      expect(other.prepare('SELECT COUNT(*) AS n FROM receipts').get()).toEqual({ n: 0 });
    } finally {
      other.close();
    }
    expect(count('receipts')).toBe(1);
  });
});

describe('ON DELETE CASCADE', () => {
  it('removes the line items and alerts of a deleted receipt', () => {
    const id = insertReceipt();
    insertItem(id, 0);
    insertItem(id, 1);
    insertAlert(id, 'return_window');
    insertAlert(id, 'needs_review');

    db.prepare('DELETE FROM receipts WHERE id = ?').run(id);

    expect(count('receipts')).toBe(0);
    expect(count('line_items')).toBe(0);
    expect(count('alerts')).toBe(0);
  });

  it('leaves the children of other receipts untouched', () => {
    const doomed = insertReceipt();
    const kept = insertReceipt();
    insertItem(doomed, 0);
    insertItem(kept, 0);
    insertAlert(doomed, 'warranty_expiry');
    insertAlert(kept, 'warranty_expiry');

    db.prepare('DELETE FROM receipts WHERE id = ?').run(doomed);

    expect(count('line_items', 'receipt_id = ?', kept)).toBe(1);
    expect(count('alerts', 'receipt_id = ?', kept)).toBe(1);
    expect(count('line_items')).toBe(1);
    expect(count('alerts')).toBe(1);
  });

  it('keeps a price-hike alert on the newer receipt and nulls related_receipt_id when the prior bill is deleted', () => {
    const prior = insertReceipt();
    const latest = insertReceipt();
    insertAlert(latest, 'price_hike', { related: prior });

    db.prepare('DELETE FROM receipts WHERE id = ?').run(prior);

    expect(db.prepare('SELECT receipt_id, related_receipt_id FROM alerts').all()).toEqual([
      { receipt_id: latest, related_receipt_id: null },
    ]);
  });

  it('rejects children that reference a missing receipt', () => {
    expect(() => insertItem(9999, 0)).toThrow(/FOREIGN KEY constraint failed/);
    expect(() => insertAlert(9999, 'needs_review')).toThrow(/FOREIGN KEY constraint failed/);
  });
});

describe('UNIQUE constraints', () => {
  it('blocks a second alert of the same type for one receipt', () => {
    const id = insertReceipt();
    insertAlert(id, 'return_window');
    expect(() => insertAlert(id, 'return_window')).toThrow(/UNIQUE constraint failed: alerts\.receipt_id, alerts\.type/);
    expect(count('alerts')).toBe(1);
  });

  it('allows different alert types on one receipt and the same type on different receipts', () => {
    const a = insertReceipt();
    const b = insertReceipt();
    insertAlert(a, 'return_window');
    insertAlert(a, 'warranty_expiry');
    insertAlert(b, 'return_window');
    expect(count('alerts')).toBe(3);
  });

  it('lets INSERT OR IGNORE re-run alert creation without duplicating', () => {
    const id = insertReceipt();
    const stmt = db.prepare("INSERT OR IGNORE INTO alerts (receipt_id, type, message) VALUES (?, 'needs_review', 'm')");
    expect(stmt.run(id).changes).toBe(1);
    expect(stmt.run(id).changes).toBe(0);
    expect(count('alerts')).toBe(1);
  });

  it('blocks a second receipt with the same file_sha256', () => {
    const sha = 'f'.repeat(64);
    insertReceipt({ file_sha256: sha });
    expect(() => insertReceipt({ file_sha256: sha })).toThrow(/UNIQUE constraint failed: receipts\.file_sha256/);
    expect(count('receipts')).toBe(1);
  });

  it('supports ON CONFLICT(file_sha256) DO NOTHING RETURNING id for dedup', () => {
    const sha = 'e'.repeat(64);
    const sql = `INSERT INTO receipts (file_sha256, original_filename, stored_path, mime_type, source,
                   merchant, purchase_date, currency, minor_unit_exponent, total_minor, extraction_method, confidence)
                 VALUES (?, 'r.txt', 'p', 'text/plain', 'upload', 'Shop', '2024-01-02', 'USD', 2, 100, 'deterministic', 100)
                 ON CONFLICT(file_sha256) DO NOTHING RETURNING id`;
    const first = db.prepare(sql).get(sha) as { id: number } | undefined;
    const second = db.prepare(sql).get(sha) as { id: number } | undefined;
    expect(first?.id).toBeTypeOf('number');
    expect(second).toBeUndefined();
    expect(count('receipts')).toBe(1);
  });

  it('blocks a duplicate (receipt_id, position) line item', () => {
    const id = insertReceipt();
    insertItem(id, 0);
    expect(() => insertItem(id, 0)).toThrow(/UNIQUE constraint failed: line_items\.receipt_id, line_items\.position/);
  });
});

describe('migration 0002 (recurring)', () => {
  it('adds receipts.series_key, alerts.severity with its CHECK, and the series index', () => {
    const db = freshDb();
    const cols = (t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string; notnull: number; dflt_value: string | null }[]);
    expect(cols('receipts').map((c) => c.name)).toContain('series_key');
    const severity = cols('alerts').find((c) => c.name === 'severity');
    expect(severity).toMatchObject({ notnull: 1, dflt_value: "'info'" });
    const idx = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_receipts_series'").get();
    expect(idx).toBeDefined();
    db.close();
  });

  it('rejects an unknown severity and defaults to info', () => {
    const db = freshDb();
    db.prepare(
      `INSERT INTO receipts (id, file_sha256, original_filename, stored_path, mime_type, source, extraction_method, confidence, needs_review)
       VALUES (1, ?, 'x', 'x', 'text/plain', 'seed', 'deterministic', 0, 1)`,
    ).run('a'.repeat(64));
    db.prepare("INSERT INTO alerts (receipt_id, type, message) VALUES (1, 'needs_review', 'm')").run();
    expect(db.prepare('SELECT severity FROM alerts').get()).toEqual({ severity: 'info' });
    expect(() => db.prepare("INSERT INTO alerts (receipt_id, type, message, severity) VALUES (1, 'price_hike', 'm', 'urgent')").run()).toThrow(/CHECK/);
    db.close();
  });
});
