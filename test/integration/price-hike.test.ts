// Tasks 5.1 to 5.5: recurring-bill and price-hike detection through persistReceipt(), on an
// in-memory database with migrations 0001 and 0002.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Database } from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addDays } from '@/lib/deadlines';
import { ingestFile } from '@/lib/ingest/ingestFile';
import { detectRecurring, evaluateReceipt } from '@/lib/recurring/detect';
import { fixtureBytes } from '../helpers/fixtures';
import { freshDb } from '../helpers/db';
import { hikeAlerts, hikeRow, persistBill } from '../helpers/series';

let db: Database;
beforeEach(() => {
  db = freshDb();
});
afterEach(() => {
  db.close();
});

const D0 = '2024-02-15';
const bill = (over: Parameters<typeof persistBill>[1]) => persistBill(db, over);

describe('no prior, and the first pair of a series', () => {
  it('a single receipt is neither recurring nor a hike', () => {
    const id = bill({ date: D0, total: 1549 });
    expect(hikeRow(db, id)).toMatchObject({ is_recurring: 0, price_hike_detected: 0, price_hike_delta_minor: null });
    expect(hikeAlerts(db)).toEqual([]);
  });

  it('a hike on the first pair is flagged, with the exact delta and one alert', () => {
    const a = bill({ date: D0, total: 1549 });
    const b = bill({ date: addDays(D0, 30), total: 1799 });
    expect(hikeRow(db, a)).toMatchObject({ is_recurring: 0, price_hike_detected: 0 });
    expect(hikeRow(db, b)).toMatchObject({ is_recurring: 1, price_hike_detected: 1, price_hike_delta_minor: 250 });
    expect(hikeAlerts(db)).toEqual([
      {
        receipt_id: b,
        message: 'StreamFlix: USD 15.49 -> USD 17.99 (+USD 2.50, +16.1%)',
        delta_minor: 250,
        related_receipt_id: a,
        severity: 'warning',
        resolved_at: null,
      },
    ]);
  });
});

describe('cadence band boundaries (one prior, price rose)', () => {
  const cases: [number, boolean][] = [
    [1, false], [5, false], [6, true], [7, true], [8, true], [9, false],
    [14, false], [26, false], [27, true], [30, true], [33, true], [34, false],
    [60, false], [87, false], [88, true], [94, true], [95, false],
    [359, false], [360, true], [371, true], [372, false],
  ];
  it.each(cases)('a gap of %i days is flagged: %s', (gap, flagged) => {
    bill({ date: D0, total: 1000 });
    const b = bill({ date: addDays(D0, gap), total: 1100 });
    expect(hikeRow(db, b).price_hike_detected).toBe(flagged ? 1 : 0);
    expect(hikeRow(db, b).is_recurring).toBe(flagged ? 1 : 0);
    expect(hikeAlerts(db)).toHaveLength(flagged ? 1 : 0);
  });

  it('a gap of 0 days (same date) is not a prior', () => {
    bill({ date: D0, total: 1000, salt: 'a' });
    const b = bill({ date: D0, total: 1100, salt: 'b' });
    expect(hikeRow(db, b)).toMatchObject({ is_recurring: 0, price_hike_detected: 0 });
  });
});

describe('what counts as an increase', () => {
  it('an unchanged price after a hike is recurring but raises no new alert', () => {
    bill({ date: D0, total: 1549 });
    const b = bill({ date: addDays(D0, 30), total: 1799 });
    const c = bill({ date: addDays(D0, 60), total: 1799 });
    expect(hikeRow(db, c)).toMatchObject({ is_recurring: 1, price_hike_detected: 0, price_hike_delta_minor: null });
    expect(hikeAlerts(db).map((a) => a.receipt_id)).toEqual([b]);
  });

  it('a lower price is recurring and not a hike', () => {
    bill({ date: D0, total: 1799 });
    const b = bill({ date: addDays(D0, 30), total: 1549 });
    expect(hikeRow(db, b)).toMatchObject({ is_recurring: 1, price_hike_detected: 0 });
    expect(hikeAlerts(db)).toEqual([]);
  });

  it('the baseline is the most recent prior, so a second hike compares with the first new price', () => {
    bill({ date: D0, total: 1000 });
    bill({ date: addDays(D0, 30), total: 1200 });
    const c = bill({ date: addDays(D0, 60), total: 1500 });
    expect(hikeRow(db, c).price_hike_delta_minor).toBe(300);
    expect(hikeAlerts(db, c)[0].related_receipt_id).not.toBeNull();
  });

  it('only the latest gap is checked: a skipped bill earlier in the history does not hide a hike', () => {
    bill({ date: D0, total: 1000 });
    bill({ date: addDays(D0, 100), total: 1000 }); // a 100-day gap: not recurring
    const c = bill({ date: addDays(D0, 130), total: 1300 }); // 30 days after the previous one
    expect(hikeRow(db, c)).toMatchObject({ is_recurring: 1, price_hike_detected: 1, price_hike_delta_minor: 300 });
  });
});

describe('series identity', () => {
  it('a currency change starts a new series', () => {
    bill({ date: D0, total: 1549, currency: 'USD' });
    const b = bill({ date: addDays(D0, 30), total: 1799, currency: 'EUR' });
    expect(hikeRow(db, b)).toMatchObject({ is_recurring: 0, price_hike_detected: 0 });
    const c = bill({ date: addDays(D0, 60), total: 1999, currency: 'EUR' });
    expect(hikeRow(db, c)).toMatchObject({ is_recurring: 1, price_hike_detected: 1, price_hike_delta_minor: 200 });
  });

  it('merchant spelling and the month in the item name do not split a series', () => {
    bill({ merchant: 'Netflix, Inc.', item: 'Premium - Jan 2024', date: '2024-01-15', total: 1549 });
    const b = bill({ merchant: 'NETFLIX INC', item: 'Premium - Feb 2024', date: '2024-02-14', total: 1799 });
    expect(hikeRow(db, b)).toMatchObject({ price_hike_detected: 1, merchant_key: 'netflix', series_key: 'netflix|premium' });
  });

  it('a different item or merchant is a different series', () => {
    bill({ item: 'Basic Plan', date: D0, total: 999 });
    const b = bill({ item: 'Premium Plan', date: addDays(D0, 30), total: 1799 });
    const c = bill({ merchant: 'OtherFlix', date: addDays(D0, 30), total: 1799, salt: 'c' });
    expect(hikeRow(db, b).is_recurring).toBe(0);
    expect(hikeRow(db, c).is_recurring).toBe(0);
  });

  it('a receipt without a merchant has no series key and joins none', () => {
    bill({ merchant: null, date: D0, total: 1000 });
    const b = bill({ merchant: null, date: addDays(D0, 30), total: 1500 });
    expect(hikeRow(db, b)).toMatchObject({ series_key: null, merchant_key: null, is_recurring: 0, price_hike_detected: 0 });
  });

  it('a receipt that needs review is neither a prior nor a candidate', () => {
    bill({ date: D0, total: 1000, needsReview: true });
    const b = bill({ date: addDays(D0, 30), total: 1500 });
    expect(hikeRow(db, b).is_recurring).toBe(0);
    const c = bill({ date: addDays(D0, 60), total: 1900, needsReview: true, salt: 'c' });
    expect(hikeRow(db, c)).toMatchObject({ is_recurring: 0, price_hike_detected: 0 });
    expect(hikeAlerts(db)).toEqual([]);
  });
});

describe('out-of-order ingest', () => {
  it('inserting an earlier invoice after a later one makes the later one qualify', () => {
    const later = bill({ date: addDays(D0, 30), total: 1799 });
    expect(hikeRow(db, later).price_hike_detected).toBe(0);
    const earlier = bill({ date: D0, total: 1549 });
    expect(hikeRow(db, earlier)).toMatchObject({ is_recurring: 0, price_hike_detected: 0 });
    expect(hikeRow(db, later)).toMatchObject({ is_recurring: 1, price_hike_detected: 1, price_hike_delta_minor: 250 });
    expect(hikeAlerts(db)).toMatchObject([{ receipt_id: later, related_receipt_id: earlier, delta_minor: 250 }]);
  });

  it('clears a flag that no longer qualifies when a closer invoice is inserted', () => {
    const a = bill({ date: D0, total: 1549 });
    const b = bill({ date: addDays(D0, 30), total: 1799 });
    expect(hikeAlerts(db, b)).toHaveLength(1);
    // A bill 10 days before b is b's new prior: the gap is 10 days, outside every band.
    const c = bill({ date: addDays(D0, 20), total: 1700 });
    expect(hikeRow(db, b)).toMatchObject({ is_recurring: 0, price_hike_detected: 0, price_hike_delta_minor: null });
    expect(hikeAlerts(db, b)).toEqual([]);
    expect(hikeRow(db, c)).toMatchObject({ is_recurring: 0 }); // 20 days after a
    expect(hikeRow(db, a).is_recurring).toBe(0);
  });

  it('re-points the alert to the new prior and updates the delta', () => {
    const a = bill({ date: D0, total: 1000 });
    const b = bill({ date: addDays(D0, 60), total: 1500 }); // 60 days: not recurring
    expect(hikeRow(db, b).price_hike_detected).toBe(0);
    const c = bill({ date: addDays(D0, 30), total: 1200 }); // between a and b
    expect(hikeRow(db, c)).toMatchObject({ price_hike_detected: 1, price_hike_delta_minor: 200 });
    expect(hikeRow(db, b)).toMatchObject({ price_hike_detected: 1, price_hike_delta_minor: 300 });
    expect(hikeAlerts(db, b)[0]).toMatchObject({ related_receipt_id: c, delta_minor: 300 });
    expect(a).toBeGreaterThan(0);
  });

  it('only the nearest later receipt is re-evaluated, which is all that can change', () => {
    bill({ date: D0, total: 1000 });
    const mid = bill({ date: addDays(D0, 30), total: 1000 });
    const last = bill({ date: addDays(D0, 60), total: 1300 });
    expect(hikeRow(db, last).price_hike_delta_minor).toBe(300);
    bill({ date: addDays(D0, 10), total: 999, salt: 'x' }); // lands before mid; last keeps mid as its prior
    expect(hikeRow(db, last).price_hike_delta_minor).toBe(300);
    expect(hikeRow(db, mid).is_recurring).toBe(0); // its prior is now 20 days away
  });
});

describe('idempotency, severity and thresholds', () => {
  it('running detection again leaves exactly one alert and the same flags', () => {
    bill({ date: D0, total: 1549 });
    const b = bill({ date: addDays(D0, 30), total: 1799 });
    for (let i = 0; i < 4; i++) detectRecurring(db, b);
    expect(hikeAlerts(db)).toHaveLength(1);
    expect(hikeRow(db, b)).toMatchObject({ price_hike_detected: 1, price_hike_delta_minor: 250 });
  });

  it('severity is critical at an increase of 20% or more and warning below it', () => {
    const sev = (from: number, to: number): string => {
      const fresh = freshDb();
      try {
        persistBill(fresh, { date: D0, total: from });
        const id = persistBill(fresh, { date: addDays(D0, 30), total: to });
        return hikeAlerts(fresh, id)[0].severity;
      } finally {
        fresh.close();
      }
    };
    expect(sev(1000, 1200)).toBe('critical'); // exactly 20%
    expect(sev(1000, 1199)).toBe('warning');
    expect(sev(1549, 1799)).toBe('warning'); // 16.1%
    expect(sev(1000, 5000)).toBe('critical');
    expect(sev(1000, 1001)).toBe('warning');
  });

  it('honours the threshold percentage passed in, and the default flags any increase', () => {
    bill({ date: D0, total: 1549 });
    const b = bill({ date: addDays(D0, 30), total: 1799 }); // +16.1%
    expect(evaluateReceipt(db, b, 16)?.hike).not.toBeNull();
    expect(evaluateReceipt(db, b, 17)?.hike).toBeNull();
    expect(hikeAlerts(db, b)).toEqual([]); // cleared by the stricter threshold
    expect(evaluateReceipt(db, b, 0)?.hike).not.toBeNull();
    expect(hikeAlerts(db, b)).toHaveLength(1);
  });

  it('a resolved alert is not reopened or rewritten', () => {
    bill({ date: D0, total: 1549 });
    const b = bill({ date: addDays(D0, 30), total: 1799 });
    db.prepare("UPDATE alerts SET resolved_at = '2024-04-01T00:00:00Z', message = 'resolved by user' WHERE receipt_id = ? AND type = 'price_hike'").run(b);
    detectRecurring(db, b);
    expect(hikeAlerts(db, b)).toMatchObject([{ message: 'resolved by user', resolved_at: '2024-04-01T00:00:00Z' }]);
  });

  it('returns null for a receipt that cannot join a series, and for an unknown id', () => {
    const id = bill({ date: D0, total: 1000, needsReview: true });
    expect(evaluateReceipt(db, id)).toBeNull();
    expect(detectRecurring(db, id)).toBeNull();
    expect(detectRecurring(db, 9999)).toBeNull();
  });

  it('a year-0001 date outside the deadline module range joins no series instead of throwing', () => {
    db.prepare(
      `INSERT INTO receipts (id, file_sha256, original_filename, stored_path, mime_type, source, extraction_method, confidence, needs_review,
         merchant, merchant_key, series_key, purchase_date, currency, minor_unit_exponent, total_minor)
       VALUES (1, ?, 'x', 'x', 'text/plain', 'seed', 'deterministic', 100, 0, 'M', 'm', 'm|', '0000-01-01', 'USD', 2, 100),
              (2, ?, 'x', 'x', 'text/plain', 'seed', 'deterministic', 100, 0, 'M', 'm', 'm|', '0000-01-31', 'USD', 2, 200)`,
    ).run('b'.repeat(64), 'c'.repeat(64));
    expect(evaluateReceipt(db, 2)).toEqual({ isRecurring: false, hike: null });
  });
});

describe('severity on other alerts', () => {
  it('needs_review alerts are warning and deadline alerts are info', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-sev-'));
    try {
      const r = await ingestFile({
        bytes: fixtureBytes('edge-unreadable-total'),
        filename: 'u.txt',
        source: 'upload',
        db,
        deps: { vaultDir: path.join(root, 'v'), inboxDir: path.join(root, 'i') },
      });
      const rows = db.prepare('SELECT type, severity FROM alerts WHERE receipt_id = ? ORDER BY type').all(r.receiptId) as { type: string; severity: string }[];
      expect(rows).toEqual([
        { type: 'needs_review', severity: 'warning' },
        { type: 'return_window', severity: 'info' },
        { type: 'warranty_expiry', severity: 'info' },
      ]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('the streaming fixtures (AC 2.3)', () => {
  it('the later invoice carries exactly one price_hike alert and the earlier one none', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-stream-'));
    try {
      const run = (name: 'streaming-earlier' | 'streaming-latest') =>
        ingestFile({
          bytes: fixtureBytes(name),
          filename: `${name}.txt`,
          source: 'upload',
          db,
          deps: { vaultDir: path.join(root, 'v'), inboxDir: path.join(root, 'i') },
        });
      const a = await run('streaming-earlier');
      const b = await run('streaming-latest');
      expect(hikeRow(db, a.receiptId!)).toMatchObject({ is_recurring: 0, price_hike_detected: 0 });
      expect(hikeRow(db, b.receiptId!)).toMatchObject({ is_recurring: 1, price_hike_detected: 1, price_hike_delta_minor: 250 });
      expect(hikeAlerts(db)).toMatchObject([{ receipt_id: b.receiptId, delta_minor: 250, related_receipt_id: a.receiptId, severity: 'warning' }]);
      // The same two files again add nothing.
      await run('streaming-latest');
      expect(hikeAlerts(db)).toHaveLength(1);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
