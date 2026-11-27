// Tasks 4.8 and 4.9: the calendar routes on an in-memory database.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Database } from 'better-sqlite3';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleBulkCalendar, handleReceiptCalendar, MAX_BULK_EVENTS } from '@/lib/api/calendar';
import { unfold } from '@/lib/ics/fold';
import { ingestFile } from '@/lib/ingest/ingestFile';
import { fixtureBytes, type FixtureName } from '../helpers/fixtures';
import { freshDb } from '../helpers/db';

let db: Database;
let root: string;
const TODAY = '2024-01-01';

beforeEach(() => {
  db = freshDb();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-cal-'));
});
afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

async function ingest(name: FixtureName): Promise<number> {
  const r = await ingestFile({
    bytes: fixtureBytes(name),
    filename: `${name}.txt`,
    source: 'upload',
    db,
    deps: { vaultDir: path.join(root, 'vault'), inboxDir: path.join(root, 'inbox') },
  });
  return r.receiptId!;
}
const setCreatedAt = (id: number, iso: string): void => {
  db.prepare('UPDATE receipts SET created_at = ? WHERE id = ?').run(iso, id);
};

const url = (p: string, query = ''): Request => new Request(`http://localhost${p}${query}`);
const single = (id: string | number, query = '') =>
  handleReceiptCalendar(url(`/api/receipts/${id}/calendar.ics`, query), String(id), { db });
const bulk = (query = '', today = TODAY) => handleBulkCalendar(url('/api/calendar.ics', query), { db, today: () => today });
const logical = async (res: Response): Promise<string[]> => unfold(await res.text()).split('\r\n');
const events = (lines: string[]): number => lines.filter((l) => l === 'BEGIN:VEVENT').length;
const field = (lines: string[], name: string): string[] => lines.filter((l) => l.startsWith(`${name}`)).map((l) => l.slice(name.length));

describe('GET /api/receipts/[id]/calendar.ics', () => {
  it('returns the return and warranty events with the documented headers', async () => {
    const id = await ingest('electronics-warranty');
    setCreatedAt(id, '2024-03-14T10:15:00.000Z');
    const res = single(id);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/calendar; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe(`attachment; filename="papertrail-receipt-${id}.ics"`);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');

    const text = await res.text();
    expect(text.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(text.endsWith('END:VCALENDAR\r\n')).toBe(true);
    const lines = unfold(text).split('\r\n');
    expect(events(lines)).toBe(2);
    expect(field(lines, 'UID:')).toEqual([`receipt-${id}-return@papertrail.local`, `receipt-${id}-warranty@papertrail.local`]);
    expect(field(lines, 'DTSTAMP:')).toEqual(['20240314T101500Z', '20240314T101500Z']);
    expect(field(lines, 'DTSTART;VALUE=DATE:')).toEqual(['20240413', '20250314']);
    expect(field(lines, 'DTEND;VALUE=DATE:')).toEqual(['20240414', '20250315']);
    expect(field(lines, 'SUMMARY:')).toEqual([
      'Return deadline: Sony WH-1000XM5 Wireless Headphones (BestBuy)',
      'Warranty expires: Sony WH-1000XM5 Wireless Headphones (BestBuy)',
    ]);
  });

  it('describes only the estimated deadline as an estimate', async () => {
    const id = await ingest('electronics-warranty');
    const lines = await logical(single(id));
    const descriptions = field(lines, 'DESCRIPTION:').filter((d) => d.includes('Estimated'));
    expect(descriptions).toHaveLength(1); // the 30-day return window, not the printed warranty
    expect(descriptions[0]).toContain('standard 30-day policy assumed');
  });

  it('filters by kind', async () => {
    const id = await ingest('electronics-warranty');
    const ret = await logical(single(id, '?kind=return'));
    expect(field(ret, 'UID:')).toEqual([`receipt-${id}-return@papertrail.local`]);
    const warranty = await logical(single(id, '?kind=warranty'));
    expect(field(warranty, 'UID:')).toEqual([`receipt-${id}-warranty@papertrail.local`]);
    expect(events(await logical(single(id, '?kind=all')))).toBe(2);
  });

  it('alarm: 3 days by default, a given number, and none', async () => {
    const id = await ingest('electronics-warranty');
    expect(field(await logical(single(id)), 'TRIGGER:')).toEqual(['-P3D', '-P3D']);
    expect(field(await logical(single(id, '?alarm=7')), 'TRIGGER:')).toEqual(['-P7D', '-P7D']);
    expect(field(await logical(single(id, '?alarm=0')), 'TRIGGER:')).toEqual(['-P0D', '-P0D']);
    expect(field(await logical(single(id, '?alarm=60')), 'TRIGGER:')).toEqual(['-P60D', '-P60D']);
    const none = await logical(single(id, '?alarm=none'));
    expect(none).not.toContain('BEGIN:VALARM');
    expect(events(none)).toBe(2);
  });

  it('is byte-identical on every download', async () => {
    const id = await ingest('electronics-warranty');
    expect(await single(id).text()).toBe(await single(id).text());
  });

  describe('400 invalid_request', () => {
    it.each(['0', '01', 'abc', '-1', '1.5', '12345678901234567', '1 ', '1;DROP', '%31'])('id %j', (id) => {
      const res = handleReceiptCalendar(url('/api/receipts/x/calendar.ics'), id, { db });
      expect(res.status).toBe(400);
    });

    it.each(['?kind=refund', "?kind=return'", '?kind=', '?kind=RETURN'])('kind %j', async (q) => {
      const id = await ingest('electronics-warranty');
      const res = single(id, q);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_request' });
    });

    it.each(['?alarm=-1', '?alarm=61', '?alarm=abc', '?alarm=3.5', '?alarm=', '?alarm=007', '?alarm=NONE', '?alarm=%2B3'])('alarm %j', async (q) => {
      const id = await ingest('electronics-warranty');
      expect(single(id, q).status).toBe(400);
    });

    it('is checked before the receipt lookup', () => {
      expect(single(424242, '?kind=bad').status).toBe(400);
    });
  });

  describe('404', () => {
    it('not_found for a receipt that does not exist, including an id above the safe-integer range', async () => {
      for (const id of ['999999', '9999999999999999']) {
        const res = handleReceiptCalendar(url('/x'), id, { db });
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({ error: 'not_found' });
      }
    });

    it('no_deadline for a receipt without deadlines', async () => {
      const id = await ingest('restaurant-split');
      const res = single(id);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'no_deadline' });
      expect(res.headers.get('content-type')).toContain('application/json');
    });

    it('no_deadline when the requested kind has none', async () => {
      const id = await ingest('electronics-warranty');
      db.prepare('UPDATE receipts SET return_deadline = NULL, return_window_days = NULL WHERE id = ?').run(id);
      expect(single(id, '?kind=return').status).toBe(404);
      expect(single(id, '?kind=warranty').status).toBe(200);
    });
  });
});

describe('GET /api/calendar.ics', () => {
  it('lists every deadline on or after the date, in date order, with the bulk filename', async () => {
    const a = await ingest('electronics-warranty'); // 2024-04-13, 2025-03-14
    const b = await ingest('edge-standard-return'); // 2024-10-12, 2025-09-12
    await ingest('restaurant-split'); // none
    await ingest('streaming-latest'); // none
    const res = bulk();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="papertrail-deadlines.ics"');
    expect(res.headers.get('content-type')).toBe('text/calendar; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const lines = await logical(res);
    expect(field(lines, 'DTSTART;VALUE=DATE:')).toEqual(['20240413', '20241012', '20250314', '20250912']);
    expect(field(lines, 'UID:')).toEqual([
      `receipt-${a}-return@papertrail.local`,
      `receipt-${b}-return@papertrail.local`,
      `receipt-${a}-warranty@papertrail.local`,
      `receipt-${b}-warranty@papertrail.local`,
    ]);
  });

  it('from= drops earlier deadlines and includes the day itself; the default is today (UTC)', async () => {
    await ingest('electronics-warranty');
    await ingest('edge-standard-return');
    expect(field(await logical(bulk('?from=2024-10-12')), 'DTSTART;VALUE=DATE:')).toEqual(['20241012', '20250314', '20250912']);
    expect(field(await logical(bulk('?from=2024-10-13')), 'DTSTART;VALUE=DATE:')).toEqual(['20250314', '20250912']);
    expect(field(await logical(bulk('', '2025-01-01')), 'DTSTART;VALUE=DATE:')).toEqual(['20250314', '20250912']);
  });

  it('filters by kind and honours the alarm', async () => {
    await ingest('electronics-warranty');
    await ingest('edge-standard-return');
    const ret = await logical(bulk('?kind=return&alarm=none'));
    expect(field(ret, 'DTSTART;VALUE=DATE:')).toEqual(['20240413', '20241012']);
    expect(ret).not.toContain('BEGIN:VALARM');
    expect(field(await logical(bulk('?kind=warranty&alarm=5')), 'TRIGGER:')).toEqual(['-P5D', '-P5D']);
  });

  it('skips receipts with no deadline, such as one with an unreadable purchase date', async () => {
    const r = await ingestFile({
      bytes: Buffer.from('Shop\nDate: 03/04/2024\nItem  $1.00\nTotal  $1.00\n'),
      filename: 'amb.txt',
      source: 'upload',
      db,
      deps: { vaultDir: path.join(root, 'vault'), inboxDir: path.join(root, 'inbox') },
    });
    expect(r.status).toBe('needs_review');
    const res = bulk();
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'no_deadline' });
  });

  it('404 no_deadline when nothing is on or after the date', async () => {
    await ingest('electronics-warranty');
    const res = bulk('?from=2999-01-01');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'no_deadline' });
  });

  it(`returns at most ${MAX_BULK_EVENTS} events, the earliest first`, async () => {
    const insert = db.prepare(
      `INSERT INTO receipts (file_sha256, original_filename, stored_path, mime_type, source, extraction_method,
         confidence, needs_review, return_window_days, return_deadline)
       VALUES (?, 'x', 'x', 'text/plain', 'seed', 'deterministic', 0, 1, 30, ?)`,
    );
    db.transaction(() => {
      for (let i = 0; i < MAX_BULK_EVENTS + 100; i++) {
        const sha = i.toString(16).padStart(64, '0');
        const day = 1 + (i % 28);
        const month = 1 + Math.floor(i / 28 / 4) % 12;
        insert.run(sha, `2030-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
      }
    })();
    const lines = await logical(bulk('?from=2030-01-01&alarm=none'));
    expect(events(lines)).toBe(MAX_BULK_EVENTS);
    const starts = field(lines, 'DTSTART;VALUE=DATE:');
    expect([...starts].sort()).toEqual(starts);
  });

  describe('400 invalid_request', () => {
    it.each(['?kind=refund', '?alarm=61', '?alarm=x', '?from=2024-02-30', '?from=tomorrow', '?from=2024-1-1', "?from=2024-01-01'%20OR%20'1'='1", '?from='])('%j', async (q) => {
      const res = bulk(q);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_request' });
    });
  });
});

describe('route files', () => {
  let tmp: string;
  let receiptRoute: typeof import('@/app/api/receipts/[id]/calendar.ics/route');
  let bulkRoute: typeof import('@/app/api/calendar.ics/route');

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-cal-route-'));
    // getDb() seeds the sample receipts only when PAPERTRAIL_DEMO_MODE=true; the route-files suite
    // needs them (receipt #1 is the electronics purchase), so we opt in here.
    vi.stubEnv('PAPERTRAIL_DEMO_MODE', 'true');
    vi.stubEnv('PAPERTRAIL_DB_PATH', path.join(tmp, 'db', 'p.db'));
    vi.stubEnv('PAPERTRAIL_VAULT_DIR', path.join(tmp, 'vault'));
    vi.stubEnv('INBOX_DIR', path.join(tmp, 'inbox'));
    vi.resetModules();
    receiptRoute = await import('@/app/api/receipts/[id]/calendar.ics/route');
    bulkRoute = await import('@/app/api/calendar.ics/route');
  });
  afterAll(async () => {
    const { getDb } = await import('@/lib/db/connection');
    getDb().close();
    delete (globalThis as { __papertrailDb?: unknown }).__papertrailDb;
    vi.unstubAllEnvs();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('awaits params, which is a Promise in Next.js 15', async () => {
    const bad = await receiptRoute.GET(url('/api/receipts/abc/calendar.ics'), { params: Promise.resolve({ id: 'abc' }) });
    expect(bad.status).toBe(400);
    const missing = await receiptRoute.GET(url('/api/receipts/42/calendar.ics'), { params: Promise.resolve({ id: '42' }) });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'not_found' });
  });

  it('the bulk route reads the seeded singleton database', async () => {
    // Receipt 1 is the seeded electronics purchase. Explicit `from` dates keep this independent of today.
    const seeded = await bulkRoute.GET(url('/api/calendar.ics', '?from=2024-01-01'));
    expect(seeded.status).toBe(200);
    expect(field(await logical(seeded), 'UID:')).toEqual(['receipt-1-return@papertrail.local', 'receipt-1-warranty@papertrail.local']);
    const none = await bulkRoute.GET(url('/api/calendar.ics', '?from=2999-01-01'));
    expect(none.status).toBe(404);
    expect(await none.json()).toEqual({ error: 'no_deadline' });
  });

  it('exports only what Next.js allows from a route file', () => {
    expect(Object.keys(receiptRoute).sort()).toEqual(['GET', 'runtime']);
    expect(Object.keys(bulkRoute).sort()).toEqual(['GET', 'runtime']);
    expect(receiptRoute.runtime).toBe('nodejs');
  });
});
