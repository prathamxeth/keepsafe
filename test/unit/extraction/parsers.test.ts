// Task 3.5: every receipt fixture goes through extract() and validateExtraction(). Assertions cover
// the parsed fields, the term sources, and the validation outcome (flags, reasons, confidence, delta).
import { describe, expect, it } from 'vitest';
import { extract } from '@/lib/extraction/extract';
import type { ExtractedLineItem, ReviewReason, TermSpec } from '@/lib/extraction/types';
import { validateExtraction } from '@/lib/extraction/validate';
import { FIXTURE_NAMES, fixtureBytes, type FixtureName } from '../../helpers/fixtures';

interface Expected {
  merchant: string | null;
  purchase_date: string;
  currency: string;
  exponent: number;
  items: ExtractedLineItem[];
  tax: number | null;
  tip: number | null;
  total: number | null;
  return_term: TermSpec;
  warranty_term: TermSpec;
  recurring?: boolean;
  /** Validation outcome. */
  confidence: number;
  needs_review: boolean;
  reasons: ReviewReason[];
  delta: number;
}

const item = (description: string, amount_minor: number, quantity = 1): ExtractedLineItem => ({
  description,
  quantity,
  amount_minor,
});
const unprinted: TermSpec = { source: 'unprinted' };
const none: TermSpec = { source: 'none' };
const clean = { confidence: 100, needs_review: false, reasons: [] as ReviewReason[], delta: 0 };

const EXPECTED: Record<FixtureName, Expected> = {
  'electronics-warranty': {
    merchant: 'BestBuy', purchase_date: '2024-03-14', currency: 'USD', exponent: 2,
    items: [item('Sony WH-1000XM5 Wireless Headphones', 34999)],
    tax: 0, tip: null, total: 34999,
    return_term: unprinted,
    warranty_term: { source: 'printed', term: { value: 1, unit: 'years' } },
    ...clean,
  },
  'restaurant-split': {
    merchant: 'The Copper Kettle', purchase_date: '2024-04-06', currency: 'USD', exponent: 2,
    items: [item('Margherita Pizza', 1400), item('Caesar Salad', 950), item('Linguine Vongole', 1900), item('Sparkling Water', 700, 2)],
    tax: 396, tip: 891, total: 6237,
    return_term: none, warranty_term: none,
    ...clean,
  },
  'streaming-earlier': {
    merchant: 'StreamFlix, Inc.', purchase_date: '2024-02-15', currency: 'USD', exponent: 2,
    items: [item('Premium Plan - Feb 2024', 1549)],
    tax: null, tip: null, total: 1549,
    return_term: none, warranty_term: none, recurring: true,
    ...clean,
  },
  'streaming-latest': {
    merchant: 'StreamFlix, Inc.', purchase_date: '2024-03-16', currency: 'USD', exponent: 2,
    items: [item('Premium Plan - Mar 2024', 1799)],
    tax: null, tip: null, total: 1799,
    return_term: none, warranty_term: none, recurring: true,
    ...clean,
  },
  'edge-unreadable-total': {
    merchant: 'Corner Cafe', purchase_date: '2024-05-01', currency: 'USD', exponent: 2,
    items: [item('Latte', 350), item('Croissant', 425)],
    tax: null, tip: null, total: null,
    return_term: unprinted, warranty_term: unprinted,
    confidence: 0, needs_review: true, reasons: ['total_unreadable'], delta: 0,
  },
  'edge-imbalance-2': {
    merchant: 'Ace Hardware', purchase_date: '2024-05-18', currency: 'USD', exponent: 2,
    items: [item('Claw Hammer', 1200), item('Box of Nails', 800)],
    tax: 100, tip: null, total: 2102,
    return_term: unprinted, warranty_term: unprinted,
    confidence: 80, needs_review: true, reasons: ['balance_mismatch', 'tax_or_tip_unreadable'], delta: 2,
  },
  'edge-jpy': {
    merchant: 'Sakura Stationery', purchase_date: '2024-06-10', currency: 'JPY', exponent: 0,
    items: [item('Notebook', 480), item('Pen Set', 1200)],
    tax: 168, tip: null, total: 1848,
    return_term: unprinted, warranty_term: unprinted,
    ...clean,
  },
  'edge-kwd': {
    merchant: 'Al Salam Furniture', purchase_date: '2024-07-21', currency: 'KWD', exponent: 3,
    items: [item('Sofa Set', 1450000), item('Coffee Table', 1120500)],
    tax: null, tip: null, total: 2570500,
    return_term: unprinted, warranty_term: unprinted,
    ...clean,
  },
  'edge-european-comma': {
    merchant: 'Elektro Schmidt', purchase_date: '2024-03-14', currency: 'EUR', exponent: 2,
    items: [item('Kaffeemaschine', 129900), item('Kaffeebohnen', 1990, 2)],
    tax: 25059, tip: null, total: 156949,
    return_term: unprinted, warranty_term: unprinted,
    ...clean,
  },
  'edge-leap-day': {
    merchant: 'Pixel Tech', purchase_date: '2024-02-29', currency: 'USD', exponent: 2,
    items: [item('USB-C Charger', 2499)],
    tax: null, tip: null, total: 2499,
    return_term: unprinted,
    warranty_term: { source: 'printed', term: { value: 1, unit: 'years' } },
    ...clean,
  },
  'edge-dec31': {
    merchant: 'Year End Mart', purchase_date: '2023-12-31', currency: 'USD', exponent: 2,
    items: [item('Wall Calendar', 900), item('Planner', 1500)],
    tax: 192, tip: null, total: 2592,
    return_term: { source: 'printed', term: { value: 30, unit: 'days' } },
    warranty_term: unprinted,
    ...clean,
  },
  'edge-standard-return': {
    merchant: 'Home Goods Depot', purchase_date: '2024-09-12', currency: 'USD', exponent: 2,
    items: [item('Blender', 5999), item('Toaster', 3450)],
    tax: 756, tip: null, total: 10205,
    return_term: { source: 'standard' }, warranty_term: unprinted,
    ...clean,
  },
  'edge-no-merchant': {
    merchant: null, purchase_date: '2024-08-02', currency: 'USD', exponent: 2,
    items: [item('Coffee Beans', 1100), item('Filter Papers', 450)],
    tax: null, tip: null, total: 1550,
    return_term: unprinted, warranty_term: unprinted,
    confidence: 80, needs_review: true, reasons: ['missing_merchant'], delta: 0,
  },
};

async function run(name: FixtureName) {
  const outcome = await extract(fixtureBytes(name), { vision: null });
  if (outcome.status !== 'ok') throw new Error(`${name}: ${JSON.stringify(outcome)}`);
  return outcome;
}

describe('fixtures', () => {
  it('has an expectation for every fixture file', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual([...FIXTURE_NAMES].sort());
    expect(FIXTURE_NAMES).toHaveLength(13);
  });

  describe.each(FIXTURE_NAMES)('%s', (name) => {
    const e = EXPECTED[name];

    it('parses to the expected fields and term sources', async () => {
      const { parsed, extracted } = await run(name);
      expect(parsed).toMatchObject({
        merchant: e.merchant,
        purchase_date: e.purchase_date,
        currency: e.currency,
        minor_unit_exponent: e.exponent,
        tax_minor: e.tax,
        tip_minor: e.tip,
        total_minor: e.total,
        return_term: e.return_term,
        warranty_term: e.warranty_term,
        is_recurring: e.recurring ?? false,
      });
      expect(parsed.line_items).toEqual(e.items);
      expect(extracted.extraction_method).toBe('deterministic');
    });

    it('holds only integer minor units', async () => {
      const { extracted } = await run(name);
      const amounts = [
        ...extracted.line_items.map((i) => i.amount_minor),
        ...[extracted.tax_minor, extracted.tip_minor, extracted.total_minor].filter((v): v is number => v !== null),
      ];
      for (const a of amounts) expect(Number.isSafeInteger(a)).toBe(true);
      for (const i of extracted.line_items) expect(Number.isInteger(i.quantity) && i.quantity > 0).toBe(true);
    });

    it('validates with the expected flags, reasons, confidence and balance delta', async () => {
      const { extracted } = await run(name);
      const v = validateExtraction(extracted);
      expect(v.status).toBe('ok');
      if (v.status !== 'ok') return;
      expect(v.receipt.confidence).toBe(e.confidence);
      expect(v.receipt.needs_review).toBe(e.needs_review);
      expect(v.receipt.review_reasons).toEqual(e.reasons);
      expect(v.balance_delta_minor).toBe(e.delta);
      // Validation flags a receipt but never changes an extracted value.
      expect({ ...v.receipt, confidence: 0, needs_review: false, review_reasons: [] }).toEqual({
        ...extracted,
        confidence: 0,
        needs_review: false,
        review_reasons: [],
      });
    });

    it('is deterministic: the same bytes give the same output', async () => {
      expect(await run(name)).toEqual(await run(name));
    });

    it('reads every sourced value from a substring of the document', async () => {
      const { parsed, text } = await run(name);
      expect(text).not.toBeNull();
      for (const p of parsed.provenance) expect(text).toContain(p.source);
    });
  });

  it('an unreadable total is null in the parser output, then total_unreadable with confidence 0', async () => {
    const { parsed, extracted } = await run('edge-unreadable-total');
    expect(parsed.total_minor).toBeNull();
    const v = validateExtraction(extracted);
    expect(v.status === 'ok' && v.receipt).toMatchObject({ needs_review: true, confidence: 0, total_minor: null });
    expect(v.status === 'ok' && v.receipt.review_reasons).toContain('total_unreadable');
    expect(v.status === 'ok' && v.receipt.review_reasons).not.toContain('balance_mismatch');
  });

  it('an imbalance of 2 gives balance_mismatch and keeps the printed total', async () => {
    const { extracted } = await run('edge-imbalance-2');
    const v = validateExtraction(extracted);
    expect(v.status === 'ok' && v.receipt.review_reasons).toContain('balance_mismatch');
    expect(v.status === 'ok' && v.receipt.total_minor).toBe(2102);
    expect(v.status === 'ok' && v.balance_delta_minor).toBe(2);
  });

  it('the two streaming invoices are 27 to 33 days apart and the later total is higher', async () => {
    const a = (await run('streaming-earlier')).parsed;
    const b = (await run('streaming-latest')).parsed;
    const day = (d: string): number => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8)) / 86_400_000;
    const gap = day(b.purchase_date!) - day(a.purchase_date!);
    expect(gap).toBeGreaterThanOrEqual(27);
    expect(gap).toBeLessThanOrEqual(33);
    expect(b.total_minor! - a.total_minor!).toBe(250);
  });
});
