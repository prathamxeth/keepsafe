// Feature: papertrail, Property 6: Ask My Drawer grounding
// **Validates: Requirements 3.2**
//
// Generated vaults are seeded into a real in-memory SQLite database. The property checks the
// answer and every citation against the rows that SQLite actually stores. It also sends a lying
// phraser through the optional LLM path on every run.
import type { Database } from 'better-sqlite3';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import { answerQuestion } from '@/lib/ask/answer';
import { isStopWord } from '@/lib/ask/parseQuestion';
import { verifyAnswer } from '@/lib/ask/verify';
import { freshDb } from '../../../../helpers/db';
import { persistBill } from '../../../../helpers/series';

const word = fc.stringMatching(/^[A-Z][a-z]{2,8}$/);
// Generated merchant tokens must be real search terms, not query stop words. This keeps the
// property focused on grounding rather than intentionally asking for a token the parser removes.
const merchant = word.filter((value) => !isStopWord(value));
const item = word.filter((value) => !isStopWord(value));
const date = fc
  .record({ y: fc.integer({ min: 2020, max: 2030 }), m: fc.integer({ min: 1, max: 12 }), d: fc.integer({ min: 1, max: 28 }) })
  .map(({ y, m, d }) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
const bill = fc.record({ merchant, item, date, total: fc.integer({ min: 1, max: 1_000_000 }) });
const vaultArb = fc.array(bill, { minLength: 1, maxLength: 7 });

const questionArb = fc.oneof(
  fc.constantFrom(
    'hello',
    'what is the meaning of life?',
    'find receipts',
    "find ' OR 1=1; DROP TABLE receipts; --",
    'total spent this month',
    'total spent last year',
    'which price went up?',
    'when does my warranty expire?',
    'return deadline',
  ),
  fc.string({ unit: 'grapheme', maxLength: 120 }),
  word.map((w) => `find ${w}`),
  fc.record({ a: word, b: word }).map(({ a, b }) => `find ${a} ${b}`),
);

const countReceipts = (db: Database): number => (db.prepare('SELECT COUNT(*) AS n FROM receipts').get() as { n: number }).n;

function assertCitationsMatchRows(db: Database, response: Awaited<ReturnType<typeof answerQuestion>>): void {
  const receiptCitations = response.citations.filter((c) => c.kind === 'receipt');
  const receiptIds = new Set((db.prepare('SELECT id FROM receipts').all() as { id: number }[]).map((r) => r.id));
  for (const c of receiptCitations) {
    expect(c.receipt_id).not.toBeNull();
    expect(receiptIds.has(c.receipt_id!)).toBe(true);
    const row = db.prepare('SELECT id, total_minor, currency, purchase_date FROM receipts WHERE id = ?').get(c.receipt_id) as {
      id: number;
      total_minor: number | null;
      currency: string | null;
      purchase_date: string | null;
    };
    expect(c.amount_minor).toBe(row.total_minor);
    expect(c.currency).toBe(row.currency);
    expect(c.purchase_date).toBe(row.purchase_date);
    if (c.kind === 'receipt' && c.amount_minor !== null && c.currency !== null) expect(c.amount_display).toMatch(new RegExp(`^[-]?${c.currency} `));
  }
  for (const aggregate of response.citations.filter((c) => c.kind === 'aggregate')) {
    const members = response.citations.filter((c) => c.kind === 'receipt' && aggregate.receipt_ids?.includes(c.receipt_id!));
    expect(members.length).toBe(aggregate.receipt_ids?.length ?? 0);
    expect(members.every((m) => m.currency === aggregate.currency)).toBe(true);
    expect(aggregate.amount_minor).toBe(members.reduce((sum, m) => sum + (m.amount_minor ?? 0), 0));
  }
}

describe('Property 6: Ask My Drawer grounding', () => {
  afterEach(() => {
    // No singleton is touched; this is only a guard against an accidental global database.
    expect((globalThis as { __papertrailDb?: unknown }).__papertrailDb).toBeUndefined();
  });

  it('every generated question returns only stored citations and a verifiable answer', async () => {
    await fc.assert(
      fc.asyncProperty(vaultArb, questionArb, async (vault, question) => {
        const db = freshDb();
        try {
          for (const b of vault) persistBill(db, b);
          const before = countReceipts(db);
          const response = await answerQuestion(db, question, '2024-06-15');
          expect(countReceipts(db)).toBe(before);
          expect(response.citations.length === 0).toBe(response.status === 'not_found');
          if (response.status === 'not_found') expect(response.answer).not.toMatch(/\d/);
          expect(verifyAnswer(response.answer, response.citations).ok).toBe(true);
          assertCitationsMatchRows(db, response);
        } finally {
          db.close();
        }
      }),
    );
  });

  it('a lying LLM phraser is rejected and the verified template is returned', async () => {
    await fc.assert(
      fc.asyncProperty(vaultArb, async (vault) => {
        const db = freshDb();
        try {
          for (const b of vault) persistBill(db, b);
          const before = countReceipts(db);
          const merchantName = vault[0].merchant;
          const response = await answerQuestion(db, `find ${merchantName}`, '2024-06-15', {
            env: { ASK_LLM_PROVIDER: 'stub' },
            phraser: async () => 'Receipt #999999 costs USD 999999.99 on 2099-09-09.',
          });
          expect(response.status).toBe('answered');
          expect(response.phrasing).toBe('template');
          expect(response.answer).not.toContain('999999.99');
          expect(response.answer).not.toContain('#999999');
          expect(verifyAnswer(response.answer, response.citations).ok).toBe(true);
          assertCitationsMatchRows(db, response);
          expect(countReceipts(db)).toBe(before);
        } finally {
          db.close();
        }
      }),
    );
  });

  it('SQL-like strings never change the row count or become SQL syntax', async () => {
    await fc.assert(
      fc.asyncProperty(vaultArb, fc.string({ unit: 'grapheme', maxLength: 200 }), async (vault, suffix) => {
        const db = freshDb();
        try {
          for (const b of vault) persistBill(db, b);
          const before = countReceipts(db);
          const q = `find ${suffix} ' OR 1=1; DROP TABLE receipts; --`;
          const response = await answerQuestion(db, q, '2024-06-15');
          expect(countReceipts(db)).toBe(before);
          expect(response.status === 'not_found' || response.status === 'answered').toBe(true);
          expect(verifyAnswer(response.answer, response.citations).ok).toBe(true);
        } finally {
          db.close();
        }
      }),
    );
  });
});
