// Feature: papertrail, Property 3: SHA-256 dedup idempotency
// **Validates: Requirements 1.2**
//
// Every run uses its own in-memory database (freshDb(), no seed, never the singleton) and its
// own temporary vault and inbox folders.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Database } from 'better-sqlite3';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ingestFile, type IngestResult } from '@/lib/ingest/ingestFile';
import { sha256 } from '@/lib/ingest/hash';
import { freshDb } from '../../../../helpers/db';

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------
const word = fc.stringMatching(/^[A-Z][a-z]{2,10}$/);
const merchant = fc.array(word, { minLength: 1, maxLength: 3 }).map((w) => w.join(' '));
const isoDate = fc
  .record({
    y: fc.integer({ min: 2000, max: 2035 }),
    m: fc.integer({ min: 1, max: 12 }),
    d: fc.integer({ min: 1, max: 28 }), // always a real calendar date
  })
  .map(({ y, m, d }) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
const itemMinor = fc.integer({ min: 1, max: 99_999 });

/** Integer minor units to "$12.34" with string arithmetic only. */
function usd(minor: number): string {
  const s = String(minor).padStart(3, '0');
  return `$${s.slice(0, -2)}.${s.slice(-2)}`;
}

/**
 * A plain-text receipt built from generated parts. The total is the exact sum, so most
 * documents are created. The property holds either way: it asserts on dedup, not on parsing.
 */
const receiptDocArb: fc.Arbitrary<string> = fc
  .record({
    merchant,
    date: isoDate,
    items: fc.array(fc.record({ description: word, amount: itemMinor }), { minLength: 1, maxLength: 6 }),
    tax: fc.option(fc.integer({ min: 0, max: 9_999 }), { nil: null }),
  })
  .map(({ merchant: m, date, items, tax }) => {
    const sub = items.reduce((a, i) => a + i.amount, 0);
    return [
      m,
      `Date: ${date}`,
      '',
      ...items.map((i) => `${i.description}   ${usd(i.amount)}`),
      '',
      `Subtotal   ${usd(sub)}`,
      ...(tax === null ? [] : [`Tax   ${usd(tax)}`]),
      `Total   ${usd(sub + (tax ?? 0))}`,
      '',
    ].join('\n');
  });

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------
interface Env {
  db: Database;
  vaultDir: string;
  inboxDir: string;
}

async function withEnv<T>(fn: (env: Env) => Promise<T>): Promise<T> {
  const db = freshDb();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-p3-'));
  try {
    return await fn({ db, vaultDir: path.join(root, 'vault'), inboxDir: path.join(root, 'inbox') });
  } finally {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const ingest = (env: Env, bytes: Buffer): Promise<IngestResult> =>
  ingestFile({
    bytes,
    filename: 'receipt.txt',
    source: 'upload',
    db: env.db,
    deps: { vaultDir: env.vaultDir, inboxDir: env.inboxDir },
  });

const count = (db: Database, table: string, where = '1', ...args: unknown[]): number =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...args) as { n: number }).n;

const vaultFiles = (env: Env): string[] => (fs.existsSync(env.vaultDir) ? fs.readdirSync(env.vaultDir).sort() : []);

// ---------------------------------------------------------------------------
// Property 3
// ---------------------------------------------------------------------------
describe('Property 3: SHA-256 dedup idempotency', () => {
  it('ingesting the same bytes N times (sequentially or concurrently) leaves exactly one receipt', async () => {
    await fc.assert(
      fc.asyncProperty(receiptDocArb, fc.integer({ min: 2, max: 6 }), fc.boolean(), async (doc, n, concurrent) => {
        const bytes = Buffer.from(doc, 'utf8');
        const sha = sha256(bytes);

        await withEnv(async (env) => {
          let results: IngestResult[];
          let afterFirst: { items: number; alerts: number } | null = null;
          if (concurrent) {
            results = await Promise.all(Array.from({ length: n }, () => ingest(env, bytes)));
          } else {
            results = [];
            for (let i = 0; i < n; i++) {
              results.push(await ingest(env, bytes));
              if (i === 0) afterFirst = { items: count(env.db, 'line_items'), alerts: count(env.db, 'alerts') };
            }
          }

          // Exactly one row for the hash, and no other rows.
          expect(count(env.db, 'receipts', 'file_sha256 = ?', sha)).toBe(1);
          expect(count(env.db, 'receipts')).toBe(1);
          const id = (env.db.prepare('SELECT id FROM receipts WHERE file_sha256 = ?').get(sha) as { id: number }).id;

          // One result stored the receipt, every other is a duplicate of it. Sequentially it is the first.
          const stored = results.filter((r) => r.status === 'created' || r.status === 'needs_review');
          const duplicates = results.filter((r) => r.status === 'duplicate');
          expect(stored).toHaveLength(1);
          expect(duplicates).toHaveLength(n - 1);
          if (!concurrent) expect(results[0]).toBe(stored[0]);
          for (const r of results) {
            expect(r.sha256).toBe(sha);
            expect(r.receiptId).toBe(id);
          }

          // Later ingests add no line items or alerts.
          if (afterFirst) {
            expect(count(env.db, 'line_items')).toBe(afterFirst.items);
            expect(count(env.db, 'alerts')).toBe(afterFirst.alerts);
          }
          expect(count(env.db, 'line_items', 'receipt_id = ?', id)).toBe(count(env.db, 'line_items'));
          expect(count(env.db, 'alerts', 'receipt_id = ?', id)).toBe(count(env.db, 'alerts'));

          // One vault file, named by the hash.
          expect(vaultFiles(env)).toEqual([`${sha}.txt`]);
        });

        // The counts equal those of a single ingest in a database of its own.
        const single = await withEnv(async (env) => {
          await ingest(env, bytes);
          return { items: count(env.db, 'line_items'), alerts: count(env.db, 'alerts') };
        });
        await withEnv(async (env) => {
          await Promise.all(Array.from({ length: n }, () => ingest(env, bytes)));
          expect({ items: count(env.db, 'line_items'), alerts: count(env.db, 'alerts') }).toEqual(single);
        });
      }),
    );
  });

  it('bytes that differ in any one position produce a separate receipt', async () => {
    await fc.assert(
      fc.asyncProperty(
        receiptDocArb,
        fc.nat(),
        fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789'),
        async (doc, pos, replacement) => {
          const original = Buffer.from(doc, 'utf8');
          const i = pos % original.length;
          const mutated = Buffer.from(original);
          // Always a different byte, so the two documents differ in exactly one position.
          const next = replacement.charCodeAt(0) === original[i] ? (replacement === 'a' ? 'b' : 'a') : replacement;
          mutated[i] = next.charCodeAt(0);
          expect(mutated.equals(original)).toBe(false);

          await withEnv(async (env) => {
            const a = await ingest(env, original);
            const b = await ingest(env, mutated);
            expect(['created', 'needs_review']).toContain(a.status);
            expect(['created', 'needs_review']).toContain(b.status); // never a duplicate of the original
            expect(a.sha256).not.toBe(b.sha256);
            expect(b.receiptId).not.toBe(a.receiptId);
            expect(count(env.db, 'receipts')).toBe(2);
            expect(vaultFiles(env)).toEqual([`${sha256(original)}.txt`, `${sha256(mutated)}.txt`].sort());

            // Re-ingesting either one is a duplicate of its own receipt, not of the other.
            expect(await ingest(env, mutated)).toMatchObject({ status: 'duplicate', receiptId: b.receiptId });
            expect(await ingest(env, original)).toMatchObject({ status: 'duplicate', receiptId: a.receiptId });
            expect(count(env.db, 'receipts')).toBe(2);
          });
        },
      ),
    );
  });

  it('the same bytes under different filenames and sources are still one receipt', async () => {
    await fc.assert(
      fc.asyncProperty(
        receiptDocArb,
        fc.constantFrom('watcher', 'upload', 'email') as fc.Arbitrary<'watcher' | 'upload' | 'email'>,
        fc.constantFrom('watcher', 'upload', 'email') as fc.Arbitrary<'watcher' | 'upload' | 'email'>,
        word,
        word,
        async (doc, sourceA, sourceB, nameA, nameB) => {
          const bytes = Buffer.from(doc, 'utf8');
          await withEnv(async (env) => {
            const a = await ingestFile({ bytes, filename: `${nameA}.txt`, source: sourceA, db: env.db, deps: { vaultDir: env.vaultDir, inboxDir: env.inboxDir } });
            const b = await ingestFile({ bytes, filename: `${nameB}.pdf`, source: sourceB, db: env.db, deps: { vaultDir: env.vaultDir, inboxDir: env.inboxDir } });
            expect(b).toMatchObject({ status: 'duplicate', receiptId: a.receiptId });
            expect(count(env.db, 'receipts')).toBe(1);
          });
        },
      ),
    );
  });
});
