import type { Database } from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ExtractedReceipt } from '@/lib/extraction/types';
import { validateExtraction } from '@/lib/extraction/validate';
import { sha256 } from '@/lib/ingest/hash';
import {
  persistReceipt,
  type PersistContext,
  type ValidatedReceipt,
} from '@/lib/ingest/persistReceipt';
import { freshDb } from '../helpers/db';

let db: Database;

beforeEach(() => {
  db = freshDb();
});

afterEach(() => {
  db.close();
});

/** A balanced receipt: 1000 + 500 + tax 120 + tip 80 = 1700. */
function baseReceipt(over: Partial<ExtractedReceipt> = {}): ExtractedReceipt {
  return {
    merchant: 'Corner Cafe',
    purchase_date: '2024-02-29',
    currency: 'USD',
    minor_unit_exponent: 2,
    line_items: [
      { description: 'Coffee beans', quantity: 1, amount_minor: 1000 },
      { description: 'Mug', quantity: 2, amount_minor: 500 },
    ],
    tax_minor: 120,
    tip_minor: 80,
    total_minor: 1700,
    return_window: null,
    warranty: null,
    is_recurring: false,
    extraction_method: 'deterministic',
    confidence: 0,
    needs_review: false,
    review_reasons: [],
    ...over,
  };
}

function validated(over: Partial<ExtractedReceipt> = {}): ValidatedReceipt {
  const result = validateExtraction(baseReceipt(over));
  if (result.status !== 'ok') throw new Error('fixture failed validation');
  return result;
}

function ctx(name: string): PersistContext {
  return {
    sha256: sha256(new TextEncoder().encode(name)),
    originalFilename: `${name}.txt`,
    storedPath: `data/vault/${name}.txt`,
    mimeType: 'text/plain',
    source: 'upload',
  };
}

function count(table: 'receipts' | 'line_items' | 'alerts'): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

interface ReceiptRow {
  id: number;
  balance_delta_minor: number;
  needs_review: number;
  confidence: number;
  review_reasons: string;
  total_minor: number | null;
}

function receiptRow(id: number): ReceiptRow {
  return db.prepare('SELECT * FROM receipts WHERE id = ?').get(id) as ReceiptRow;
}

function alertsFor(id: number): Array<{ type: string; message: string }> {
  return db.prepare('SELECT type, message FROM alerts WHERE receipt_id = ?').all(id) as Array<{
    type: string;
    message: string;
  }>;
}

describe('persistReceipt', () => {
  it('stores a balanced receipt with its line items in order and no alert', () => {
    const result = persistReceipt(db, validated(), ctx('balanced'));
    expect(result.status).toBe('created');

    const row = receiptRow(result.receiptId);
    expect(row.balance_delta_minor).toBe(0);
    expect(row.needs_review).toBe(0);
    expect(row.confidence).toBe(100);
    expect(JSON.parse(row.review_reasons)).toEqual([]);

    const items = db
      .prepare('SELECT position, description, quantity, amount_minor FROM line_items WHERE receipt_id = ? ORDER BY position')
      .all(result.receiptId);
    expect(items).toEqual([
      { position: 0, description: 'Coffee beans', quantity: 1, amount_minor: 1000 },
      { position: 1, description: 'Mug', quantity: 2, amount_minor: 500 },
    ]);
    expect(alertsFor(result.receiptId)).toEqual([]);
  });

  it('stores a delta of 1 unflagged, without an alert', () => {
    const result = persistReceipt(db, validated({ total_minor: 1701 }), ctx('delta-1'));
    expect(result.status).toBe('created');
    const row = receiptRow(result.receiptId);
    expect(row.balance_delta_minor).toBe(1);
    expect(row.needs_review).toBe(0);
    expect(alertsFor(result.receiptId)).toEqual([]);
  });

  it('stores an unbalanced receipt as needs_review with the exact delta and a needs_review alert', () => {
    const result = persistReceipt(db, validated({ total_minor: 1750 }), ctx('unbalanced'));
    expect(result.status).toBe('needs_review');

    const row = receiptRow(result.receiptId);
    expect(row.balance_delta_minor).toBe(50);
    expect(row.needs_review).toBe(1);
    expect(JSON.parse(row.review_reasons)).toContain('balance_mismatch');

    const alerts = alertsFor(result.receiptId);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].type).toBe('needs_review');
    expect(alerts[0].message).toContain('balance_mismatch');
    expect(count('line_items')).toBe(2);
  });

  it('stores a negative delta unrounded', () => {
    const result = persistReceipt(db, validated({ total_minor: 1693 }), ctx('negative'));
    expect(receiptRow(result.receiptId).balance_delta_minor).toBe(-7);
  });

  it('stores a null total with delta 0, needs_review, total_unreadable, confidence 0 and an alert', () => {
    const result = persistReceipt(db, validated({ total_minor: null }), ctx('null-total'));
    expect(result.status).toBe('needs_review');

    const row = receiptRow(result.receiptId);
    expect(row.total_minor).toBeNull();
    expect(row.balance_delta_minor).toBe(0);
    expect(row.needs_review).toBe(1);
    expect(row.confidence).toBe(0);
    const reasons = JSON.parse(row.review_reasons) as string[];
    expect(reasons).toContain('total_unreadable');
    expect(reasons).not.toContain('balance_mismatch');
    expect(reasons).not.toContain('tax_or_tip_unreadable');

    const alerts = alertsFor(result.receiptId);
    expect(alerts.map((a) => a.type)).toEqual(['needs_review']);
    expect(alerts[0].message).toContain('total_unreadable');

    // A null total is excluded from the balance view.
    const inView = db.prepare('SELECT COUNT(*) AS n FROM v_receipt_balance WHERE id = ?').get(result.receiptId) as {
      n: number;
    };
    expect(inView.n).toBe(0);
  });

  it('returns duplicate for a repeated hash and adds no receipts, line items or alerts', () => {
    const context = ctx('dup');
    const first = persistReceipt(db, validated({ total_minor: 1750 }), context);
    expect(first.status).toBe('needs_review');
    const before = { r: count('receipts'), l: count('line_items'), a: count('alerts') };

    // Same hash, different extraction content, also flagged: would add rows if not rejected.
    const second = persistReceipt(
      db,
      validated({ total_minor: null, line_items: [{ description: 'Other', quantity: 1, amount_minor: 5 }] }),
      context,
    );
    expect(second).toEqual({ status: 'duplicate', receiptId: first.receiptId });
    expect({ r: count('receipts'), l: count('line_items'), a: count('alerts') }).toEqual(before);
    // The stored row is the first one, untouched.
    expect(receiptRow(first.receiptId).total_minor).toBe(1750);
  });

  it('stores a different hash as a separate receipt', () => {
    const a = persistReceipt(db, validated(), ctx('a'));
    const b = persistReceipt(db, validated(), ctx('b'));
    expect(a.receiptId).not.toBe(b.receiptId);
    expect(count('receipts')).toBe(2);
  });

  it('rolls back everything when a line item insert fails mid-transaction', () => {
    const good = validated();
    // Item 0 inserts fine; item 1 violates the description CHECK, after the receipt row exists.
    const broken: ValidatedReceipt = {
      ...good,
      receipt: {
        ...good.receipt,
        needs_review: true,
        line_items: [
          { description: 'Fine', quantity: 1, amount_minor: 1000 },
          { description: '   ', quantity: 1, amount_minor: 500 },
        ],
      },
    };
    const context = ctx('rollback');

    expect(() => persistReceipt(db, broken, context)).toThrow();
    expect(count('receipts')).toBe(0);
    expect(count('line_items')).toBe(0);
    expect(count('alerts')).toBe(0);

    // The failed attempt left no hash behind: the same file can be persisted afterwards.
    const retry = persistReceipt(db, good, context);
    expect(retry.status).toBe('created');
    expect(count('receipts')).toBe(1);
    expect(count('line_items')).toBe(2);
  });

  it('rolls back the receipt row when the alert insert fails', () => {
    const good = validated({ total_minor: 1750 });
    // A db trigger makes the alert insert fail after the receipt and items are written.
    db.exec(`CREATE TRIGGER fail_alert BEFORE INSERT ON alerts
             BEGIN SELECT RAISE(ABORT, 'alert insert blocked'); END`);

    expect(() => persistReceipt(db, good, ctx('alert-fail'))).toThrow(/alert insert blocked/);
    expect(count('receipts')).toBe(0);
    expect(count('line_items')).toBe(0);
    expect(count('alerts')).toBe(0);
  });
});
