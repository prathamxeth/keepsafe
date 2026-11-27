// Task 7.1: the full loop on real modules and real SQLite. Start the watcher on a temporary
// inbox with an in-memory database, drop a fixture, and the receipt appears with deadlines.
// Dropping the same bytes again is a duplicate. The streaming series raises one price-hike alert.
// A warranty question to Ask My Drawer cites the stored receipt and amount, and the .ics download
// names the same receipt and deadline.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Database } from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { answerQuestion } from '@/lib/ask/answer';
import { handleReceiptCalendar } from '@/lib/api/calendar';
import { startWatcher, type WatcherInstance } from '@/lib/ingest/watcher';
import { fixtureBytes } from '../helpers/fixtures';
import { freshDb } from '../helpers/db';

let root: string;
let watchDir: string;
let vaultDir: string;
let db: Database;
let watcher: WatcherInstance | undefined;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-e2e-'));
  watchDir = path.join(root, 'inbox');
  vaultDir = path.join(root, 'vault');
  fs.mkdirSync(watchDir);
  db = freshDb();
});

afterEach(async () => {
  if (watcher) await watcher.close();
  watcher = undefined;
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const count = (table: string, where = '1', ...args: unknown[]): number =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...args) as { n: number }).n;
const row = (id: number): Record<string, unknown> => db.prepare('SELECT * FROM receipts WHERE id = ?').get(id) as Record<string, unknown>;

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error(`condition was not met within ${timeoutMs}ms`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function start(): WatcherInstance {
  watcher = startWatcher({ watchDir, db, deps: { vaultDir } });
  return watcher;
}

describe('end to end', () => {
  it('a dropped fixture becomes a receipt with deadlines, an .ics and a grounded answer; a second drop adds nothing', async () => {
    const instance = start();
    const bytes = fixtureBytes('electronics-warranty');
    fs.writeFileSync(path.join(watchDir, 'scan.png'), bytes);

    // AC 1.1: detected and ingested within 2 seconds.
    await waitFor(() => count('receipts') === 1, 2000);
    await instance.drain();
    const id = (db.prepare('SELECT id FROM receipts').get() as { id: number }).id;

    // AC 2.1 and 2.2: stored amounts are exact integers, and the deadlines are the printed and
    // default terms computed from the purchase date.
    expect(row(id)).toMatchObject({
      merchant: 'BestBuy',
      purchase_date: '2024-03-14',
      currency: 'USD',
      total_minor: 34999,
      balance_delta_minor: 0,
      return_window_days: 30,
      return_window_is_estimated: 1,
      return_deadline: '2024-04-13',
      warranty_days: 365,
      warranty_is_estimated: 0,
      warranty_expires_on: '2025-03-14',
      source: 'watcher',
      needs_review: 0,
    });

    // AC 1.2: the same bytes again, under a different name, is a duplicate. No new rows.
    fs.writeFileSync(path.join(watchDir, 'scan-again.jpg'), bytes);
    await new Promise((resolve) => setTimeout(resolve, 900));
    await instance.drain();
    expect([count('receipts'), count('line_items'), count('alerts')]).toEqual([1, 1, 2]);

    // AC 3.1: the per-receipt .ics names this receipt and its deadlines.
    const ics = handleReceiptCalendar(
      new Request(`http://localhost/api/receipts/${id}/calendar.ics?alarm=3`),
      String(id),
      { db },
    );
    expect(ics.status).toBe(200);
    expect(ics.headers.get('content-disposition')).toBe(`attachment; filename="papertrail-receipt-${id}.ics"`);
    const text = await ics.text();
    for (const line of [
      `UID:receipt-${id}-return@papertrail.local`,
      `UID:receipt-${id}-warranty@papertrail.local`,
      'DTSTART;VALUE=DATE:20240413',
      'DTSTART;VALUE=DATE:20250314',
      'TRIGGER:-P3D',
    ]) {
      expect(text).toContain(line);
    }

    // AC 3.2: Ask My Drawer cites the same receipt id and its stored amount.
    const answer = await answerQuestion(db, 'When does my headphones warranty expire?', '2024-03-20');
    expect(answer.status).toBe('answered');
    expect(answer.citations).toEqual([
      expect.objectContaining({
        kind: 'receipt',
        receipt_id: id,
        field: 'warranty_expires_on',
        amount_minor: 34999,
        amount_display: 'USD 349.99',
        date: '2025-03-14',
      }),
    ]);
    expect(answer.answer).toContain(`receipt #${id}`);
    expect(answer.answer).toContain('USD 349.99');
  });

  it('two streaming invoices dropped out of order raise exactly one price-hike alert on the later one', async () => {
    const instance = start();
    // The later invoice lands first; the earlier one second. The alert must still land on the
    // later invoice once its prior exists.
    fs.writeFileSync(path.join(watchDir, 'invoice-later.pdf'), fixtureBytes('streaming-latest'));
    await waitFor(() => count('receipts') === 1);
    expect(count('alerts', "type = 'price_hike'")).toBe(0);

    fs.writeFileSync(path.join(watchDir, 'invoice-earlier.pdf'), fixtureBytes('streaming-earlier'));
    await waitFor(() => count('receipts') === 2);
    await instance.drain();

    const earlier = db.prepare("SELECT id FROM receipts WHERE purchase_date = '2024-02-15'").get() as { id: number };
    const later = db.prepare("SELECT id FROM receipts WHERE purchase_date = '2024-03-16'").get() as { id: number };
    expect(row(later.id)).toMatchObject({ is_recurring: 1, price_hike_detected: 1, price_hike_delta_minor: 250 });
    expect(row(earlier.id)).toMatchObject({ is_recurring: 0, price_hike_detected: 0 });
    expect(db.prepare("SELECT receipt_id, delta_minor, related_receipt_id, severity FROM alerts WHERE type = 'price_hike'").all()).toEqual([
      { receipt_id: later.id, delta_minor: 250, related_receipt_id: earlier.id, severity: 'warning' },
    ]);

    // Restarting the watcher reprocesses the folder and changes nothing.
    await instance.close();
    watcher = undefined;
    start();
    await new Promise((resolve) => setTimeout(resolve, 800));
    await instance!.drain();
    expect(count('receipts')).toBe(2);
    expect(count('alerts', "type = 'price_hike'")).toBe(1);
  });
});
