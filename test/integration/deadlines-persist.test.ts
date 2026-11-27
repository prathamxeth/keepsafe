// Tasks 4.4 and 4.10: deadlines flow from the document text through extraction into the
// receipts columns and the return_window / warranty_expiry alerts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Database } from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addDays } from '@/lib/deadlines';
import { ingestFile } from '@/lib/ingest/ingestFile';
import { fixtureBytes, type FixtureName } from '../helpers/fixtures';
import { freshDb } from '../helpers/db';

let db: Database;
let root: string;

beforeEach(() => {
  db = freshDb();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-deadlines-'));
});
afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

async function ingest(bytes: Buffer, filename = 'r.txt') {
  const r = await ingestFile({
    bytes,
    filename,
    source: 'upload',
    db,
    deps: { vaultDir: path.join(root, 'vault'), inboxDir: path.join(root, 'inbox') },
  });
  expect(['created', 'needs_review']).toContain(r.status);
  return r.receiptId!;
}
const ingestFixture = (name: FixtureName) => ingest(fixtureBytes(name), `${name}.txt`);
const ingestText = (text: string) => ingest(Buffer.from(text, 'utf8'));

interface Row {
  purchase_date: string | null;
  return_window_days: number | null;
  return_window_is_estimated: number;
  return_deadline: string | null;
  warranty_days: number | null;
  warranty_is_estimated: number;
  warranty_expires_on: string | null;
  needs_review: number;
}
const row = (id: number): Row => db.prepare('SELECT * FROM receipts WHERE id = ?').get(id) as Row;
const deadlineAlerts = (id: number) =>
  db
    .prepare("SELECT type, due_on, message, resolved_at FROM alerts WHERE receipt_id = ? AND type IN ('return_window','warranty_expiry') ORDER BY type")
    .all(id) as { type: string; due_on: string; message: string; resolved_at: string | null }[];

describe('receipts with deadlines', () => {
  it('electronics: an estimated 30-day return window and a printed 1-year warranty', async () => {
    const id = await ingestFixture('electronics-warranty');
    expect(row(id)).toMatchObject({
      purchase_date: '2024-03-14',
      return_window_days: 30,
      return_window_is_estimated: 1,
      return_deadline: '2024-04-13',
      warranty_days: 365,
      warranty_is_estimated: 0,
      warranty_expires_on: '2025-03-14',
      needs_review: 0,
    });
    const alerts = deadlineAlerts(id);
    expect(alerts.map((a) => [a.type, a.due_on])).toEqual([
      ['return_window', '2024-04-13'],
      ['warranty_expiry', '2025-03-14'],
    ]);
    expect(alerts[0].message).toContain('estimated');
    expect(alerts[1].message).not.toContain('estimated');
    expect(alerts.every((a) => a.resolved_at === null)).toBe(true);
  });

  it('"standard return policy" wording is an estimate, and so is the unprinted warranty', async () => {
    const id = await ingestFixture('edge-standard-return');
    expect(row(id)).toMatchObject({
      return_window_days: 30,
      return_window_is_estimated: 1,
      return_deadline: '2024-10-12',
      warranty_days: 365,
      warranty_is_estimated: 1,
      warranty_expires_on: '2025-09-12',
    });
    expect(deadlineAlerts(id).map((a) => a.due_on)).toEqual(['2024-10-12', '2025-09-12']);
  });

  it('a printed 30-day return term on Dec 31 is not an estimate and crosses the year end', async () => {
    const id = await ingestFixture('edge-dec31');
    expect(row(id)).toMatchObject({
      return_window_days: 30,
      return_window_is_estimated: 0,
      return_deadline: '2024-01-30',
      warranty_expires_on: '2024-12-30', // 365 days over a leap year
      warranty_is_estimated: 1,
    });
  });

  it('a leap-day purchase with a one-year warranty ends on Feb 28 of the next year', async () => {
    const id = await ingestFixture('edge-leap-day');
    expect(row(id)).toMatchObject({ warranty_expires_on: '2025-02-28', warranty_days: 365, warranty_is_estimated: 0 });
  });

  it('the stored day count always reproduces the stored date', async () => {
    for (const name of ['electronics-warranty', 'edge-standard-return', 'edge-dec31', 'edge-leap-day'] as const) {
      const r = row(await ingestFixture(name));
      expect(addDays(r.purchase_date!, r.return_window_days!)).toBe(r.return_deadline);
      expect(addDays(r.purchase_date!, r.warranty_days!)).toBe(r.warranty_expires_on);
    }
  });

  it('a receipt that needs review still gets deadlines when its purchase date is readable', async () => {
    const id = await ingestFixture('edge-unreadable-total');
    expect(row(id)).toMatchObject({ needs_review: 1, return_deadline: '2024-05-31', warranty_expires_on: '2025-05-01' });
  });

  it('the electronics and standard-return receipts can be told apart from stored flags alone', async () => {
    const a = row(await ingestFixture('electronics-warranty'));
    const b = row(await ingestFixture('edge-standard-return'));
    expect(a.warranty_is_estimated).toBe(0);
    expect(b.warranty_is_estimated).toBe(1);
  });
});

describe('receipts without deadlines', () => {
  it.each(['restaurant-split', 'streaming-earlier', 'streaming-latest'] as const)('%s has none', async (name) => {
    const id = await ingestFixture(name);
    expect(row(id)).toMatchObject({
      return_window_days: null,
      return_deadline: null,
      return_window_is_estimated: 0,
      warranty_days: null,
      warranty_expires_on: null,
      warranty_is_estimated: 0,
    });
    expect(deadlineAlerts(id)).toEqual([]);
  });

  it('a null purchase date gives no deadlines and no alerts, and no date is guessed', async () => {
    // 03/04/2024 could be March 4 or April 3, so the date is left null.
    const id = await ingestText('Shop\nDate: 03/04/2024\nItem  $1.00\nTotal  $1.00\n1-year warranty\n');
    expect(row(id)).toMatchObject({
      purchase_date: null,
      needs_review: 1,
      return_deadline: null,
      warranty_expires_on: null,
      return_window_days: null,
      warranty_days: null,
    });
    expect(deadlineAlerts(id)).toEqual([]);
  });

  it('"no returns" and "no warranty" wording gives no deadline for that kind', async () => {
    const id = await ingestText('Shop\nDate: 2024-02-01\nItem  $1.00\nTotal  $1.00\nAll sales final. Sold as-is.\n');
    expect(row(id)).toMatchObject({ return_deadline: null, warranty_expires_on: null });
    expect(deadlineAlerts(id)).toEqual([]);
  });

  it('a printed term above the limit gives no deadline, and the parser records term_out_of_range', async () => {
    const id = await ingestText('Shop\nDate: 2024-02-01\nItem  $1.00\nTotal  $1.00\n500 year warranty\nReturns within 99999 days\n');
    expect(row(id)).toMatchObject({ warranty_expires_on: null, warranty_days: null, return_deadline: null });
    const meta = JSON.parse((db.prepare('SELECT source_meta FROM receipts WHERE id = ?').get(id) as { source_meta: string }).source_meta);
    const notes = meta.extraction.provenance.filter((p: { note?: string }) => p.note === 'term_out_of_range').map((p: { field: string }) => p.field);
    expect(notes.sort()).toEqual(['return_term', 'warranty_term']);
  });

  it('a deadline that would pass year 9999 gives no deadline, and the receipt is still stored', async () => {
    const id = await ingestText('Shop\nDate: 9999-12-31\nItem  $1.00\nTotal  $1.00\n');
    expect(row(id)).toMatchObject({ purchase_date: '9999-12-31', return_deadline: null, warranty_expires_on: null });
    expect(deadlineAlerts(id)).toEqual([]);
  });
});

describe('idempotency', () => {
  it('ingesting the same document again does not add deadline alerts', async () => {
    const id = await ingestFixture('electronics-warranty');
    const again = await ingestFile({
      bytes: fixtureBytes('electronics-warranty'),
      filename: 'again.txt',
      source: 'upload',
      db,
      deps: { vaultDir: path.join(root, 'vault'), inboxDir: path.join(root, 'inbox') },
    });
    expect(again).toMatchObject({ status: 'duplicate', receiptId: id });
    expect(deadlineAlerts(id)).toHaveLength(2);
  });
});
