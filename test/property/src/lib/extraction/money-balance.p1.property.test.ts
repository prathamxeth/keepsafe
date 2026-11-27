// Feature: papertrail, Property 1: Currency integer math and balance invariant
// **Validates: Requirements 2.1**
//
// (a), (b), (e): pure money and validation properties.
// (c), (d): persistence through persistReceipt against an in-memory DB (at the end of the file).

import fc from 'fast-check';
import { afterAll, describe, expect, it } from 'vitest';
import { computeBalanceDelta, isBalanced } from '@/lib/extraction/confidence';
import { persistReceipt } from '@/lib/ingest/persistReceipt';
import { freshDb } from '../../../../helpers/db';
import { CURRENCY_EXPONENTS, formatMoney, parseMoney } from '@/lib/extraction/money';
import type { ExtractedReceipt, ExtractedLineItem } from '@/lib/extraction/types';
import { validateExtraction } from '@/lib/extraction/validate';

const MAX = Number.MAX_SAFE_INTEGER;

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

// Up to 20 items plus tax and tip = 22 terms, each at most MAX/32, so the sum stays safe.
const SMALL_CAP = Math.floor(MAX / 32);
const nonNegative = fc.integer({ min: 0, max: SMALL_CAP });

// Receipt-sized amounts. Each item is >= 1000 so the sum is >= 1000 and a total
// off by up to -1000 is still non-negative (the schema forbids a negative total).
const itemAmount = fc.integer({ min: 1000, max: 1_000_000_000 });
const smallMinor = fc.integer({ min: 0, max: 1_000_000_000 });

const word = fc.stringMatching(/^[A-Z][a-z]{2,12}$/);

const lineItem: fc.Arbitrary<ExtractedLineItem> = fc.record({
  description: word,
  quantity: fc.integer({ min: 1, max: 20 }),
  amount_minor: itemAmount,
});

const isoDate = fc
  .record({
    y: fc.integer({ min: 2000, max: 2035 }),
    m: fc.integer({ min: 1, max: 12 }),
    d: fc.integer({ min: 1, max: 28 }), // always a real calendar date
  })
  .map(({ y, m, d }) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);

const currencyCode = fc.constantFrom('USD', 'EUR', 'GBP', 'JPY', 'KWD');

interface Base {
  receipt: ExtractedReceipt; // total_minor consistent with the other amounts
  computed: number; // sum(items) + tax + tip
}

/** A fully populated, valid receipt whose total equals sum(items) + tax + tip. */
const consistentReceipt: fc.Arbitrary<Base> = fc
  .record({
    merchant: word,
    purchase_date: isoDate,
    currency: currencyCode,
    line_items: fc.array(lineItem, { minLength: 1, maxLength: 10 }),
    tax_minor: smallMinor,
    tip_minor: smallMinor,
    extraction_method: fc.constantFrom<ExtractedReceipt['extraction_method']>('deterministic', 'ocr', 'vision'),
    is_recurring: fc.boolean(),
  })
  .map((g) => {
    const computed =
      g.line_items.reduce((acc, it) => acc + it.amount_minor, 0) + g.tax_minor + g.tip_minor;
    const receipt: ExtractedReceipt = {
      merchant: g.merchant,
      purchase_date: g.purchase_date,
      currency: g.currency,
      minor_unit_exponent: CURRENCY_EXPONENTS[g.currency],
      line_items: g.line_items,
      tax_minor: g.tax_minor,
      tip_minor: g.tip_minor,
      total_minor: computed,
      return_window: null,
      warranty: null,
      is_recurring: g.is_recurring,
      extraction_method: g.extraction_method,
      confidence: 0, // recomputed by validateExtraction
      needs_review: false,
      review_reasons: [],
    };
    return { receipt, computed };
  });

function withTotal(receipt: ExtractedReceipt, total: number): ExtractedReceipt {
  return { ...receipt, total_minor: total };
}

// ---------------------------------------------------------------------------
// (a) Integer addition keeps the balance invariant
// ---------------------------------------------------------------------------

describe('P1(a): integer sums of non-negative safe integers', () => {
  it('sum(items) + tax + tip === total_minor and every value is a safe integer', () => {
    fc.assert(
      fc.property(
        fc.array(nonNegative, { maxLength: 20 }),
        nonNegative,
        nonNegative,
        (amounts, tax, tip) => {
          const itemSum = amounts.reduce((acc, a) => acc + a, 0);
          const total = itemSum + tax + tip;

          expect(itemSum + tax + tip).toBe(total);
          for (const v of [...amounts, itemSum, tax, tip, total]) {
            expect(Number.isSafeInteger(v)).toBe(true);
          }

          // The production balance helper agrees: delta 0 and balanced.
          const input = {
            merchant: null,
            purchase_date: null,
            currency: null,
            line_items: amounts.map((a) => ({ description: 'x', quantity: 1, amount_minor: a })),
            tax_minor: tax,
            tip_minor: tip,
            total_minor: total,
          };
          expect(computeBalanceDelta(input)).toBe(0);
          expect(isBalanced(input)).toBe(true);
        },
      ),
    );
  });
});

// ---------------------------------------------------------------------------
// (b) validateExtraction and the +/-1 tolerance
// ---------------------------------------------------------------------------

describe('P1(b): validateExtraction balance rule', () => {
  it('a consistent receipt passes with balance_delta_minor 0 and is not flagged', () => {
    fc.assert(
      fc.property(consistentReceipt, ({ receipt, computed }) => {
        expect(Number.isSafeInteger(computed)).toBe(true);
        const result = validateExtraction(receipt);
        expect(result.status).toBe('ok');
        if (result.status !== 'ok') return;
        expect(result.balance_delta_minor).toBe(0);
        expect(result.receipt.total_minor).toBe(computed);
        expect(result.receipt.review_reasons).not.toContain('balance_mismatch');
        expect(result.receipt.review_reasons).toEqual([]);
        expect(result.receipt.needs_review).toBe(false);
        expect(result.receipt.confidence).toBe(100);
      }),
    );
  });

  it('a total off by e in [-1, 1] passes without balance_mismatch', () => {
    fc.assert(
      fc.property(consistentReceipt, fc.integer({ min: -1, max: 1 }), ({ receipt, computed }, e) => {
        const result = validateExtraction(withTotal(receipt, computed + e));
        expect(result.status).toBe('ok');
        if (result.status !== 'ok') return;
        expect(result.balance_delta_minor).toBe(e);
        expect(result.receipt.review_reasons).not.toContain('balance_mismatch');
        expect(result.receipt.needs_review).toBe(false);
      }),
    );
  });

  it('a total off by |e| >= 2 is flagged balance_mismatch', () => {
    const offset = fc
      .tuple(fc.integer({ min: 2, max: 1000 }), fc.boolean())
      .map(([mag, negative]) => (negative ? -mag : mag));
    fc.assert(
      fc.property(consistentReceipt, offset, ({ receipt, computed }, e) => {
        // computed >= 1000 by construction, so the total stays non-negative.
        const result = validateExtraction(withTotal(receipt, computed + e));
        expect(result.status).toBe('ok');
        if (result.status !== 'ok') return;
        expect(result.balance_delta_minor).toBe(e);
        expect(result.receipt.review_reasons).toContain('balance_mismatch');
        expect(result.receipt.needs_review).toBe(true);
        // validateExtraction never rewrites extracted values.
        expect(result.receipt.total_minor).toBe(computed + e);
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// (e) formatMoney / parseMoney round trip
// ---------------------------------------------------------------------------

describe('P1(e): parseMoney(formatMoney(n)) === n', () => {
  const safeInt = fc.integer({ min: -MAX, max: MAX });

  it('round-trips for USD (exponent 2)', () => {
    fc.assert(
      fc.property(safeInt, (n) => {
        expect(parseMoney(formatMoney(n, 'USD', 2), 2)).toBe(n);
      }),
    );
  });

  it('round-trips for JPY (exponent 0)', () => {
    fc.assert(
      fc.property(safeInt, (n) => {
        expect(parseMoney(formatMoney(n, 'JPY', 0), 0)).toBe(n);
      }),
    );
  });

  it('round-trips for KWD (exponent 3) when |n| >= 1_000_000', () => {
    const large = fc.oneof(
      fc.integer({ min: 1_000_000, max: MAX }),
      fc.integer({ min: -MAX, max: -1_000_000 }),
    );
    fc.assert(
      fc.property(large, (n) => {
        expect(parseMoney(formatMoney(n, 'KWD', 3), 3)).toBe(n);
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// (c) The persisted balance matches the extracted values
// ---------------------------------------------------------------------------

describe('P1(c): persisted balance', () => {
  const db = freshDb();
  afterAll(() => db.close());

  // A distinct 64-char lowercase hex sha per run: a counter, hex-encoded and zero-padded.
  let counter = 0;
  const nextSha = (): string => (counter++).toString(16).padStart(64, '0');

  interface StoredReceipt {
    total_minor: number | null;
    tax_minor: number | null;
    tip_minor: number | null;
    balance_delta_minor: number;
    needs_review: number;
    review_reasons: string;
  }

  /** Validate, persist, and read the stored row and its line items back with SELECTs. */
  function persistAndRead(receipt: ExtractedReceipt) {
    const validated = validateExtraction(receipt);
    expect(validated.status).toBe('ok');
    if (validated.status !== 'ok') throw new Error('validation failed');

    const sha256 = nextSha();
    const result = persistReceipt(db, validated, {
      sha256,
      originalFilename: 'receipt.png',
      storedPath: `data/vault/${sha256}.png`,
      mimeType: 'image/png',
      source: 'seed',
    });
    expect(result.status === 'created' || result.status === 'needs_review').toBe(true);

    const row = db
      .prepare(
        `SELECT total_minor, tax_minor, tip_minor, balance_delta_minor, needs_review, review_reasons
           FROM receipts WHERE id = ?`,
      )
      .get(result.receiptId) as StoredReceipt;
    const items = db
      .prepare(`SELECT amount_minor FROM line_items WHERE receipt_id = ? ORDER BY position`)
      .all(result.receiptId) as { amount_minor: number }[];
    return { row, items, reasons: JSON.parse(row.review_reasons) as string[] };
  }

  /**
   * Stored identity. computeBalanceDelta defines delta = total - (sum(items) + tax + tip),
   * so the stored delta equals total - sum(items) - tax - tip (the negation of
   * sum(items) + tax + tip - total).
   */
  function expectStoredIdentity(
    stored: ReturnType<typeof persistAndRead>,
    extractedTotal: number,
  ): void {
    const { row, items } = stored;
    expect(row.total_minor).toBe(extractedTotal);
    const itemSum = items.reduce((acc, it) => acc + it.amount_minor, 0);
    expect((row.total_minor ?? 0) - (itemSum + (row.tax_minor ?? 0) + (row.tip_minor ?? 0))).toBe(
      row.balance_delta_minor,
    );
  }

  it('a balanced receipt is stored with balance_delta_minor = 0 and unflagged', () => {
    fc.assert(
      fc.property(consistentReceipt, ({ receipt, computed }) => {
        const stored = persistAndRead(receipt);
        expect(stored.row.balance_delta_minor).toBe(0);
        expect(stored.row.needs_review).toBe(0);
        expect(stored.reasons).not.toContain('balance_mismatch');
        expectStoredIdentity(stored, computed);
      }),
    );
  });

  it('a total off by e in [-1, 1] is stored unflagged with balance_delta_minor = e', () => {
    fc.assert(
      fc.property(consistentReceipt, fc.integer({ min: -1, max: 1 }), ({ receipt, computed }, e) => {
        const stored = persistAndRead(withTotal(receipt, computed + e));
        expect(stored.row.balance_delta_minor).toBe(e);
        expect(stored.row.needs_review).toBe(0);
        expect(stored.reasons).not.toContain('balance_mismatch');
        expectStoredIdentity(stored, computed + e);
      }),
    );
  });

  it('a total off by |e| >= 2 is stored flagged balance_mismatch with the exact delta', () => {
    const offset = fc
      .tuple(fc.integer({ min: 2, max: 1000 }), fc.boolean())
      .map(([mag, negative]) => (negative ? -mag : mag));
    fc.assert(
      fc.property(consistentReceipt, offset, ({ receipt, computed }, e) => {
        const stored = persistAndRead(withTotal(receipt, computed + e));
        expect(stored.row.balance_delta_minor).toBe(e);
        expect(stored.row.needs_review).toBe(1);
        expect(stored.reasons).toContain('balance_mismatch');
        expectStoredIdentity(stored, computed + e);
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// (d) A null total is stored with the placeholder delta 0, flagged, and excluded
//     from v_receipt_balance
// ---------------------------------------------------------------------------

describe('P1(d): null total', () => {
  const db = freshDb();
  afterAll(() => db.close());

  // The (c) helpers are scoped to that describe block, so this block keeps its own counter.
  let counter = 0;
  const nextSha = (): string => (counter++).toString(16).padStart(64, '0');

  interface StoredNullTotal {
    total_minor: number | null;
    balance_delta_minor: number;
    needs_review: number;
    review_reasons: string;
    confidence: number;
  }

  it('is stored with delta 0, needs_review, total_unreadable, confidence 0, and not in v_receipt_balance', () => {
    fc.assert(
      fc.property(consistentReceipt, ({ receipt }) => {
        const validated = validateExtraction({ ...receipt, total_minor: null });
        expect(validated.status).toBe('ok');
        if (validated.status !== 'ok') return;
        expect(validated.balance_delta_minor).toBe(0);

        const sha256 = nextSha();
        const result = persistReceipt(db, validated, {
          sha256,
          originalFilename: 'receipt.png',
          storedPath: `data/vault/${sha256}.png`,
          mimeType: 'image/png',
          source: 'seed',
        });
        expect(result.status).toBe('needs_review');

        const row = db
          .prepare(
            `SELECT total_minor, balance_delta_minor, needs_review, review_reasons, confidence
               FROM receipts WHERE id = ?`,
          )
          .get(result.receiptId) as StoredNullTotal;
        expect(row.total_minor).toBeNull();
        expect(row.balance_delta_minor).toBe(0);
        expect(row.needs_review).toBe(1);
        expect(JSON.parse(row.review_reasons) as string[]).toContain('total_unreadable');
        expect(row.confidence).toBe(0);

        const inView = (db.prepare(`SELECT id FROM v_receipt_balance`).all() as { id: number }[]).map(
          (r) => r.id,
        );
        expect(inView).not.toContain(result.receiptId);
      }),
    );
  });
});
