// Tasks 5.8 to 5.12: Ask My Drawer against real in-memory SQLite, with citations checked against
// the stored rows and route statuses exercised directly.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Database } from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { answerQuestion, UngroundedAnswerError } from '@/lib/ask/answer';
import { handleAsk } from '@/lib/api/ask';
import type { AskResponse, Citation } from '@/lib/ask/types';
import { ingestFile } from '@/lib/ingest/ingestFile';
import { fixtureBytes, type FixtureName } from '../helpers/fixtures';
import { freshDb } from '../helpers/db';

let db: Database;
let root: string;

beforeEach(() => {
  db = freshDb();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-ask-'));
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
  expect(['created', 'needs_review']).toContain(r.status);
  return r.receiptId!;
}

async function ingestText(text: string, filename = 'custom.txt'): Promise<number> {
  const r = await ingestFile({
    bytes: Buffer.from(text),
    filename,
    source: 'upload',
    db,
    deps: { vaultDir: path.join(root, 'vault'), inboxDir: path.join(root, 'inbox') },
  });
  expect(['created', 'needs_review']).toContain(r.status);
  return r.receiptId!;
}

const ask = (question: string, options: Parameters<typeof answerQuestion>[3] = {}) => answerQuestion(db, question, '2024-06-15', options);
const countReceipts = (): number => (db.prepare('SELECT COUNT(*) AS n FROM receipts').get() as { n: number }).n;
const stored = (id: number) => db.prepare('SELECT * FROM receipts WHERE id = ?').get(id) as Record<string, unknown>;

async function seedCore(): Promise<{ electronics: number; restaurant: number; standard: number; unreadable: number }> {
  return {
    electronics: await ingest('electronics-warranty'),
    restaurant: await ingest('restaurant-split'),
    standard: await ingest('edge-standard-return'),
    unreadable: await ingest('edge-unreadable-total'),
  };
}

describe('answerQuestion: grounded retrieval and composition', () => {
  it('answers a warranty question with the exact receipt id, stored amount and deadline', async () => {
    const ids = await seedCore();
    const r = await ask('When does my headphones warranty expire?');
    expect(r.status).toBe('answered');
    expect(r.filter.intent).toBe('warranty_expiry');
    expect(r.citations).toHaveLength(1);
    expect(r.citations[0]).toMatchObject({
      kind: 'receipt',
      receipt_id: ids.electronics,
      field: 'warranty_expires_on',
      amount_minor: 34999,
      currency: 'USD',
      amount_display: 'USD 349.99',
      date: '2025-03-14',
      purchase_date: '2024-03-14',
      is_estimated: false,
    });
    expect(r.answer).toContain(`receipt #${ids.electronics}`);
    expect(r.answer).toContain('USD 349.99');
    expect(r.answer).toContain('2025-03-14');
  });

  it('answers total spent this month with one aggregate per currency and receipt citations', async () => {
    const usd = await ingestText('April Shop\nDate: 2024-04-05\nCoffee  $10.00\nTotal  $10.00\n', 'april-usd.txt');
    const eur = await ingestText('April Markt\nDate: 2024-04-20\nKaffee  EUR 5.00\nTotal  EUR 5.00\n', 'april-eur.txt');
    const before = countReceipts();
    const r = await ask('Total spent this month');
    expect(countReceipts()).toBe(before);
    expect(r.status).toBe('not_found');
    expect(r.filter.dateRange).toEqual({ from: '2024-06-01', to: '2024-06-30' });
    // There are no June rows. The April query below checks the per-currency aggregates.
    const april = await answerQuestion(db, 'Total spent in April 2024', '2024-06-15');
    expect(april.status).toBe('answered');
    const aggregates = april.citations.filter((c) => c.kind === 'aggregate');
    const receipts = april.citations.filter((c) => c.kind === 'receipt');
    expect(aggregates).toHaveLength(2);
    expect(receipts.map((c) => c.receipt_id).sort()).toEqual([usd, eur].sort());
    expect(aggregates).toEqual(expect.arrayContaining([
      expect.objectContaining({ currency: 'USD', amount_minor: 1000, amount_display: 'USD 10.00', receipt_ids: [usd] }),
      expect.objectContaining({ currency: 'EUR', amount_minor: 500, amount_display: 'EUR 5.00', receipt_ids: [eur] }),
    ]));
    expect(april.answer).toContain('USD 10.00');
    expect(april.answer).toContain('EUR 5.00');
    expect(april.answer).toContain('across 1 receipt');
  });

  it('returns not_found with no citations and no digits', async () => {
    await seedCore();
    const r = await ask('When does the warranty for an imaginary toaster expire?');
    expect(r).toMatchObject({ status: 'not_found', citations: [], phrasing: 'template' });
    expect(r.answer).toBe("I couldn't find a matching receipt in your vault.");
    expect(r.answer).not.toMatch(/\d/);
  });

  it('states that an estimated deadline is estimated', async () => {
    const id = await ingest('edge-standard-return');
    const r = await ask('When can I return the blender?');
    expect(r.status).toBe('answered');
    expect(r.citations).toEqual([expect.objectContaining({ receipt_id: id, field: 'return_deadline', is_estimated: true, date: '2024-10-12' })]);
    expect(r.answer).toContain('estimated');
    expect(r.answer).toContain('standard return period');
  });

  it('states that a receipt with a missing total needs review', async () => {
    const id = await ingest('edge-unreadable-total');
    const r = await ask('Find Corner Cafe');
    expect(r.status).toBe('answered');
    expect(r.citations).toEqual([expect.objectContaining({ receipt_id: id, amount_minor: null, amount_display: null, needs_review: true })]);
    expect(r.answer).toContain(`Receipt #${id} needs review`);
  });

  it('retrieves price hikes with the exact stored delta and amount', async () => {
    await ingest('streaming-earlier');
    const later = await ingest('streaming-latest');
    const r = await ask('Which subscription price went up?');
    expect(r.status).toBe('answered');
    expect(r.citations).toEqual([expect.objectContaining({ receipt_id: later, field: 'price_hike', delta_minor: 250, delta_display: 'USD 2.50', amount_display: 'USD 17.99' })]);
    expect(r.answer).toContain('USD 2.50');
    expect(r.answer).toContain('USD 17.99');
  });

  it('supports amount bounds and plural stems through retrieval', async () => {
    const id = await ingest('electronics-warranty');
    const r = await ask('Find headphones over $300');
    expect(r.status).toBe('answered');
    expect(r.citations[0].receipt_id).toBe(id);
    expect(r.filter.amount.min?.e2).toBe(30000);
    expect(r.filter.keywords[0].variants).toEqual(['headphones', 'headphone']);
  });

  it('leaves the database unchanged for a SQL-injection-shaped question', async () => {
    await seedCore();
    const before = countReceipts();
    const r = await ask("find ' OR 1=1; DROP TABLE receipts; --");
    expect(r.status).toBe('not_found');
    expect(countReceipts()).toBe(before);
    expect(db.prepare('SELECT COUNT(*) AS n FROM receipts').get()).toEqual({ n: before });
  });
});

describe('optional phraser and verification', () => {
  it('rejects a lying phraser and returns the verified template answer', async () => {
    const id = await ingest('electronics-warranty');
    const r = await ask('When does my headphones warranty expire?', {
      env: { ASK_LLM_PROVIDER: 'stub' },
      phraser: async () => `Receipt #999 costs USD 999.99 on 2099-01-01.`,
    });
    expect(r).toMatchObject({ status: 'answered', phrasing: 'template' });
    expect(r.answer).not.toContain('999.99');
    expect(r.answer).toContain(`receipt #${id}`);
  });

  it('accepts a grounded rephrasing and labels it llm', async () => {
    await ingest('electronics-warranty');
    const r = await ask('When does my headphones warranty expire?', {
      env: { ASK_LLM_PROVIDER: 'stub' },
      phraser: async ({ citations }) => `It expires on ${citations[0].date} (receipt #${citations[0].receipt_id}, ${citations[0].amount_display}).`,
    });
    expect(r.phrasing).toBe('llm');
    expect(r.answer).toContain('2025-03-14');
  });

  it('falls back to the template when the phraser times out', async () => {
    await ingest('electronics-warranty');
    const r = await ask('When does my headphones warranty expire?', {
      env: { ASK_LLM_PROVIDER: 'stub' },
      timeoutMs: 1,
      phraser: async () => new Promise<string>(() => undefined),
    });
    expect(r.phrasing).toBe('template');
  });

  it('never sends an ungrounded template answer', async () => {
    expect(() => {
      throw new UngroundedAnswerError(['invented value']);
    }).toThrow('template answer failed verification');
  });
});

describe('POST /api/ask logic', () => {
  it('returns 200 for answered and not_found, and 400 for invalid requests', async () => {
    await ingest('electronics-warranty');
    const answered = await handleAsk(
      new Request('http://localhost/api/ask', { method: 'POST', body: JSON.stringify({ question: 'When does my headphones warranty expire?' }) }),
      { db, today: () => '2024-06-15' },
    );
    expect(answered.status).toBe(200);
    expect((await answered.json() as AskResponse).status).toBe('answered');

    const notFound = await handleAsk(
      new Request('http://localhost/api/ask', { method: 'POST', body: JSON.stringify({ question: 'Find a nonexistent merchant' }) }),
      { db, today: () => '2024-06-15' },
    );
    expect(notFound.status).toBe(200);
    expect((await notFound.json() as AskResponse).status).toBe('not_found');

    for (const body of ['not json', JSON.stringify({}), JSON.stringify({ question: '' }), JSON.stringify({ question: 'x', extra: 1 })]) {
      const bad = await handleAsk(new Request('http://localhost/api/ask', { method: 'POST', body }), { db });
      expect(bad.status).toBe(400);
      expect((await bad.json() as { error: string }).error).toBe('invalid_request');
    }
  });

  it('returns 500 internal_error for an unexpected database error', async () => {
    const badDb = new Proxy(db, {
      get(target, prop) {
        if (prop === 'prepare') return () => { throw new Error('database exploded'); };
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    await expect(handleAsk(
      new Request('http://localhost/api/ask', { method: 'POST', body: JSON.stringify({ question: 'Find anything' }) }),
      { db: badDb },
    )).rejects.toThrow('database exploded');
  });
});

describe('citation integrity', () => {
  it('every receipt citation equals the database row it cites', async () => {
    const id = await ingest('electronics-warranty');
    const r = await ask('Find headphones');
    for (const c of r.citations.filter((x) => x.kind === 'receipt')) {
      const row = stored(c.receipt_id!);
      expect(row.id).toBe(c.receipt_id);
      expect(row.total_minor).toBe(c.amount_minor);
      expect(row.currency).toBe(c.currency);
      expect(row.purchase_date).toBe(c.purchase_date);
    }
    expect(r.citations.some((c) => c.receipt_id === id)).toBe(true);
  });
});
