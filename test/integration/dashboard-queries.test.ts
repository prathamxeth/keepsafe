// Task 6.1: the dashboard and receipt detail queries, on the seeded sample vault plus one receipt
// that needs review (an unreadable total).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Database } from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getReceiptWithItems, getVaultSummary, getVaultVersion, listOpenAlerts, listReceipts } from '@/lib/db/queries';
import { seedVault } from '@/lib/db/seed';
import { addDays } from '@/lib/deadlines';
import { ingestFile } from '@/lib/ingest/ingestFile';
import { fixtureBytes } from '../helpers/fixtures';
import { freshDb } from '../helpers/db';
import { persistBill } from '../helpers/series';

let db: Database;
let root: string;
let ids: { electronics: number; restaurant: number; earlier: number; latest: number; review: number };

beforeEach(async () => {
  db = freshDb();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-dash-'));
  const [electronics, restaurant, earlier, latest] = seedVault(db, { vaultDir: path.join(root, 'vault') }).receiptIds;
  const review = await ingestFile({
    bytes: fixtureBytes('edge-unreadable-total'),
    filename: 'cafe.txt',
    source: 'upload',
    db,
    deps: { vaultDir: path.join(root, 'vault'), inboxDir: path.join(root, 'inbox') },
  });
  ids = { electronics, restaurant, earlier, latest, review: review.receiptId! };
});
afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('listReceipts', () => {
  it('lists the most recently added first, with flags as booleans and review reasons parsed', () => {
    const rows = listReceipts(db);
    expect(rows.map((r) => r.id)).toEqual([ids.review, ids.latest, ids.earlier, ids.restaurant, ids.electronics]);
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(ids.latest)).toMatchObject({
      merchant: 'StreamFlix, Inc.',
      total_minor: 1799,
      currency: 'USD',
      minor_unit_exponent: 2,
      is_recurring: true,
      price_hike_detected: true,
      price_hike_delta_minor: 250,
      needs_review: false,
      review_reasons: [],
      source: 'seed',
      first_item: 'Premium Plan - Mar 2024',
      item_count: 1,
    });
    expect(byId.get(ids.electronics)).toMatchObject({
      return_deadline: '2024-04-13',
      return_window_is_estimated: true,
      warranty_expires_on: '2025-03-14',
      warranty_is_estimated: false,
      first_item: 'Sony WH-1000XM5 Wireless Headphones',
    });
    expect(byId.get(ids.restaurant)).toMatchObject({ item_count: 4, first_item: 'Margherita Pizza', return_deadline: null, warranty_expires_on: null });
    expect(byId.get(ids.review)).toMatchObject({ needs_review: true, review_reasons: ['total_unreadable'], total_minor: null, source: 'upload' });
  });

  it('honours the limit and rejects a bad one', () => {
    expect(listReceipts(db, { limit: 2 }).map((r) => r.id)).toEqual([ids.review, ids.latest]);
    for (const bad of [0, -1, 1.5, 1001, Number.NaN]) expect(() => listReceipts(db, { limit: bad }), String(bad)).toThrow(RangeError);
  });

  it('is empty for an empty vault', () => {
    const empty = freshDb();
    try {
      expect(listReceipts(empty)).toEqual([]);
    } finally {
      empty.close();
    }
  });

  it('drops anything in review_reasons that is not a known reason', () => {
    db.prepare(`UPDATE receipts SET review_reasons = '["total_unreadable","made_up",3]' WHERE id = ?`).run(ids.review);
    expect(listReceipts(db).find((r) => r.id === ids.review)?.review_reasons).toEqual(['total_unreadable']);
    db.prepare(`UPDATE receipts SET review_reasons = '"not an array"' WHERE id = ?`).run(ids.review);
    expect(listReceipts(db).find((r) => r.id === ids.review)?.review_reasons).toEqual([]);
  });
});

describe('getReceiptWithItems', () => {
  it('returns null for an unknown or invalid id', () => {
    for (const id of [9999, 0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) expect(getReceiptWithItems(db, id), String(id)).toBeNull();
  });

  it('returns the restaurant bill with its line items in order and the stored amounts', () => {
    const d = getReceiptWithItems(db, ids.restaurant)!;
    expect(d).toMatchObject({
      id: ids.restaurant,
      merchant: 'The Copper Kettle',
      tax_minor: 396,
      tip_minor: 891,
      total_minor: 6237,
      balance_delta_minor: 0,
      extraction_method: 'deterministic',
      confidence: 100,
      original_filename: 'restaurant-split.txt',
      mime_type: 'text/plain',
      return_window_days: null,
      warranty_days: null,
    });
    expect(d.line_items).toEqual([
      { position: 0, description: 'Margherita Pizza', quantity: 1, amount_minor: 1400 },
      { position: 1, description: 'Caesar Salad', quantity: 1, amount_minor: 950 },
      { position: 2, description: 'Linguine Vongole', quantity: 1, amount_minor: 1900 },
      { position: 3, description: 'Sparkling Water', quantity: 2, amount_minor: 700 },
    ]);
    expect(d.alerts).toEqual([]);
  });

  it('returns the deadlines and their alerts for the electronics purchase', () => {
    const d = getReceiptWithItems(db, ids.electronics)!;
    expect(d).toMatchObject({
      return_window_days: 30,
      return_deadline: '2024-04-13',
      return_window_is_estimated: true,
      warranty_days: 365,
      warranty_expires_on: '2025-03-14',
      warranty_is_estimated: false,
    });
    expect(d.alerts.map((a) => [a.type, a.due_on, a.severity])).toEqual([
      ['return_window', '2024-04-13', 'info'],
      ['warranty_expiry', '2025-03-14', 'info'],
    ]);
  });

  it('links a price hike to the prior receipt', () => {
    const d = getReceiptWithItems(db, ids.latest)!;
    expect(d.price_hike_delta_minor).toBe(250);
    expect(d.alerts).toEqual([
      expect.objectContaining({ type: 'price_hike', delta_minor: 250, related_receipt_id: ids.earlier, severity: 'warning', resolved_at: null }),
    ]);
  });

  it('shows the review reasons and the review alert first, then the deadline alerts', () => {
    const d = getReceiptWithItems(db, ids.review)!;
    expect(d).toMatchObject({ needs_review: true, review_reasons: ['total_unreadable'], total_minor: null, confidence: 0 });
    expect(d.alerts.map((a) => a.type)).toEqual(['needs_review', 'return_window', 'warranty_expiry']);
  });

  it('includes resolved alerts with their resolution time', () => {
    db.prepare("UPDATE alerts SET resolved_at = '2024-04-01T00:00:00.000Z' WHERE receipt_id = ? AND type = 'price_hike'").run(ids.latest);
    expect(getReceiptWithItems(db, ids.latest)!.alerts[0].resolved_at).toBe('2024-04-01T00:00:00.000Z');
  });
});

describe('listOpenAlerts', () => {
  it('orders by severity, then the soonest deadline, then the newest, with receipt details for display', () => {
    const alerts = listOpenAlerts(db);
    expect(alerts.map((a) => [a.type, a.receipt_id])).toEqual([
      ['needs_review', ids.review],
      ['price_hike', ids.latest],
      ['return_window', ids.electronics], // 2024-04-13
      ['return_window', ids.review], // 2024-05-31
      ['warranty_expiry', ids.electronics], // 2025-03-14
      ['warranty_expiry', ids.review], // 2025-05-01
    ]);
    expect(alerts[1]).toMatchObject({ merchant: 'StreamFlix, Inc.', currency: 'USD', minor_unit_exponent: 2, delta_minor: 250, severity: 'warning', resolved_at: null });
  });

  it('puts a critical price hike first', () => {
    persistBill(db, { merchant: 'GymCo', item: 'Membership', date: '2024-06-01', total: 1000 });
    persistBill(db, { merchant: 'GymCo', item: 'Membership', date: addDays('2024-06-01', 30), total: 1300 }); // +30%
    expect(listOpenAlerts(db)[0]).toMatchObject({ type: 'price_hike', severity: 'critical', merchant: 'GymCo', delta_minor: 300 });
  });

  it('leaves out resolved alerts', () => {
    db.prepare("UPDATE alerts SET resolved_at = '2024-06-01T00:00:00.000Z' WHERE type = 'needs_review'").run();
    expect(listOpenAlerts(db).some((a) => a.type === 'needs_review')).toBe(false);
  });

  it('deadlinesFrom drops passed deadlines but keeps price hikes and review alerts, and keeps the day itself', () => {
    expect(listOpenAlerts(db, { deadlinesFrom: '2025-01-01' }).map((a) => [a.type, a.receipt_id])).toEqual([
      ['needs_review', ids.review],
      ['price_hike', ids.latest],
      ['warranty_expiry', ids.electronics],
      ['warranty_expiry', ids.review],
    ]);
    const onTheDay = listOpenAlerts(db, { deadlinesFrom: '2025-03-14' }).filter((a) => a.type === 'warranty_expiry');
    expect(onTheDay.map((a) => a.receipt_id)).toEqual([ids.electronics, ids.review]);
    const dayAfter = listOpenAlerts(db, { deadlinesFrom: '2025-03-15' }).filter((a) => a.type === 'warranty_expiry');
    expect(dayAfter.map((a) => a.receipt_id)).toEqual([ids.review]);
  });

  it('carries the first item, the review reasons and the estimate flag for display', () => {
    const byKey = new Map(listOpenAlerts(db).map((a) => [`${a.type}:${a.receipt_id}`, a]));
    expect(byKey.get(`needs_review:${ids.review}`)).toMatchObject({ review_reasons: ['total_unreadable'], first_item: 'Latte' });
    expect(byKey.get(`return_window:${ids.electronics}`)).toMatchObject({ is_estimated: true, first_item: 'Sony WH-1000XM5 Wireless Headphones' });
    expect(byKey.get(`warranty_expiry:${ids.electronics}`)).toMatchObject({ is_estimated: false });
    expect(byKey.get(`price_hike:${ids.latest}`)).toMatchObject({ is_estimated: false, review_reasons: [] });
  });

  it('rejects a bad deadlinesFrom or limit', () => {
    for (const bad of ['2025-02-30', 'tomorrow', '2025-1-1', '']) expect(() => listOpenAlerts(db, { deadlinesFrom: bad }), bad).toThrow(RangeError);
    expect(() => listOpenAlerts(db, { limit: 0 })).toThrow(RangeError);
  });
});

describe('getVaultSummary', () => {
  it('counts receipts, reviews, open price hikes and upcoming deadlines, with the soonest one', () => {
    expect(getVaultSummary(db, '2024-03-20')).toEqual({
      receipts: 5,
      needs_review: 1,
      open_price_hikes: 1,
      upcoming_deadlines: 4,
      next_deadline: '2024-04-13',
    });
    // Deadlines due before today are not upcoming; a deadline due today still is.
    expect(getVaultSummary(db, '2025-03-14')).toMatchObject({ upcoming_deadlines: 2, next_deadline: '2025-03-14' });
    expect(getVaultSummary(db, '2026-11-24')).toMatchObject({ upcoming_deadlines: 0, next_deadline: null });
  });

  it('leaves resolved alerts out', () => {
    db.prepare("UPDATE alerts SET resolved_at = '2024-04-01T00:00:00.000Z' WHERE type IN ('price_hike', 'return_window')").run();
    expect(getVaultSummary(db, '2024-03-20')).toMatchObject({ open_price_hikes: 0, upcoming_deadlines: 2, next_deadline: '2025-03-14' });
  });

  it('is all zero for an empty vault and rejects a bad date', () => {
    const empty = freshDb();
    try {
      expect(getVaultSummary(empty, '2024-01-01')).toEqual({ receipts: 0, needs_review: 0, open_price_hikes: 0, upcoming_deadlines: 0, next_deadline: null });
      expect(() => getVaultSummary(empty, '2024-02-30')).toThrow(RangeError);
    } finally {
      empty.close();
    }
  });
});

describe('getVaultVersion', () => {
  it('is 0.0.0.0 for an empty vault', () => {
    const empty = freshDb();
    try {
      expect(getVaultVersion(empty)).toBe('0.0.0.0');
    } finally {
      empty.close();
    }
  });

  it('is the count and largest id of receipts and of alerts', () => {
    // 5 receipts; alerts: 2 deadlines on the electronics purchase, 1 price hike, 3 on the review receipt.
    expect(getVaultVersion(db)).toBe('5.5.6.6');
  });

  it('is stable while nothing is written, and changes on any insert or delete', () => {
    const v0 = getVaultVersion(db);
    listReceipts(db);
    getReceiptWithItems(db, ids.electronics);
    listOpenAlerts(db);
    expect(getVaultVersion(db)).toBe(v0);

    persistBill(db, { merchant: 'NewShop', date: '2024-07-01', total: 100 });
    const v1 = getVaultVersion(db);
    expect(v1).not.toBe(v0);
    db.prepare("DELETE FROM alerts WHERE type = 'needs_review'").run();
    const v2 = getVaultVersion(db);
    expect(v2).not.toBe(v1);
    db.prepare('DELETE FROM receipts WHERE id = ?').run(ids.restaurant);
    expect(getVaultVersion(db)).not.toBe(v2);
  });
});
