// Task 3.3 tests: parser framework and the genericPos template, on inline text.
// Fixture-based parser tests are task 3.5.
import { describe, expect, it } from 'vitest';
import { computeConfidence } from '@/lib/extraction/confidence';
import { MAX_TERM_DAYS, MAX_TERM_MONTHS, MAX_TERM_YEARS } from '@/lib/deadlines';
import { genericPos, TERM_LIMITS } from '@/lib/extraction/parsers/genericPos';
import { parseReceipt, TEMPLATES } from '@/lib/extraction/parsers';
import type { ReceiptTemplate } from '@/lib/extraction/parsers';
import { discardUnsourced, ProvenanceTracker } from '@/lib/extraction/parsers/provenance';
import { parseDate } from '@/lib/extraction/parsers/common';
import type { ParsedReceipt } from '@/lib/extraction/types';

const ELECTRONICS = `BestBuy
Date: 2024-03-14
Order #88123

Sony WH-1000XM5 Headphones   $349.99
2 x USB-C Cable  $19.98
Discount  -$10.00

Subtotal  $359.97
Sales Tax (8.25%)  $29.70
Total  $389.67

1-year limited warranty
Returns accepted within 14 days with receipt.`;

const run = (text: string): ParsedReceipt => parseReceipt(text).parsed;

describe('genericPos', () => {
  it('reads merchant, date, items, tax, total, currency and terms as integers', () => {
    const r = run(ELECTRONICS);
    expect(r.merchant).toBe('BestBuy');
    expect(r.purchase_date).toBe('2024-03-14');
    expect(r.currency).toBe('USD');
    expect(r.minor_unit_exponent).toBe(2);
    expect(r.line_items).toEqual([
      { description: 'Sony WH-1000XM5 Headphones', quantity: 1, amount_minor: 34999 },
      { description: 'USB-C Cable', quantity: 2, amount_minor: 1998 },
      { description: 'Discount', quantity: 1, amount_minor: -1000 },
    ]);
    expect(r.tax_minor).toBe(2970);
    expect(r.tip_minor).toBeNull();
    expect(r.total_minor).toBe(38967);
    expect(r.return_term).toEqual({ source: 'printed', term: { value: 14, unit: 'days' } });
    expect(r.warranty_term).toEqual({ source: 'printed', term: { value: 1, unit: 'years' } });
    expect(r.is_recurring).toBe(false);
    expect(computeConfidence(r)).toBe(100);
  });

  it('records a source substring for every amount, date and merchant', () => {
    const r = run(ELECTRONICS);
    for (const p of r.provenance) expect(ELECTRONICS).toContain(p.source);
    const fields = r.provenance.map((p) => p.field);
    expect(fields).toEqual(
      expect.arrayContaining(['merchant', 'purchase_date', 'tax_minor', 'total_minor', 'line_items[0]', 'line_items[2]']),
    );
  });

  it('is deterministic', () => {
    expect(parseReceipt(ELECTRONICS)).toEqual(parseReceipt(ELECTRONICS));
  });

  it('leaves an unreadable total null and adds no estimate', () => {
    const r = run('Corner Cafe\nDate: 2024-05-01\nCoffee  $3.50\nTotal  ????');
    expect(r.total_minor).toBeNull();
    expect(r.line_items).toHaveLength(1);
    expect(computeConfidence(r)).toBe(0);
  });

  it('flags an amount whose label is present but whose value cannot be parsed', () => {
    const r = run('Corner Cafe\nDate: 2024-05-01\nCoffee  $3.50\nTotal  $1.2.3.4');
    expect(r.total_minor).toBeNull();
    expect(r.review_reasons).toContain('amount_unparseable');
  });

  it('does not read amounts when the currency is unknown', () => {
    const r = run('Corner Cafe\nDate: 2024-05-01\nCoffee  3.50\nTotal  3.50');
    expect(r.currency).toBeNull();
    expect(r.total_minor).toBeNull();
    expect(r.line_items).toEqual([]);
    expect(r.review_reasons).toContain('missing_currency');
  });

  it('treats a yen sign as ambiguous and reads no amounts', () => {
    const r = run('Ramen Ya\nDate: 2024-05-01\nRamen  ¥900\nTotal  ¥900');
    expect(r.currency).toBeNull();
    expect(r.review_reasons).toContain('currency_ambiguous');
    expect(r.total_minor).toBeNull();
  });

  it('reads JPY with exponent 0 when the code is printed', () => {
    const r = run('Ramen Ya\nDate: 2024-05-01\nRamen  JPY 1,200\nTotal  JPY 1,200');
    expect(r.currency).toBe('JPY');
    expect(r.total_minor).toBe(1200);
    expect(r.line_items[0].amount_minor).toBe(1200);
  });

  it('returns a null merchant when the header has no business name', () => {
    const r = run('Date: 2024-05-01\nCoffee  $3.50\nTotal  $3.50');
    expect(r.merchant).toBeNull();
    expect(r.total_minor).toBe(350);
  });

  it('keeps a merchant name that ends in a bare number', () => {
    for (const name of ['Studio 54', 'Shop 2', 'Route 66 Diner', 'Pier 39']) {
      const r = run(`${name}\nDate: 2024-05-01\nCoffee  $3.50\nTotal  $3.50`);
      expect(r.merchant, name).toBe(name);
      expect(r.total_minor, name).toBe(350);
      expect(r.line_items.map((i) => i.description), name).toEqual(['Coffee']);
    }
  });

  it('still treats a heading line with a decimal or currency amount as an item, not a merchant', () => {
    expect(run('Latte  $3.50\nCorner Cafe\nDate: 2024-05-01\nTotal  $3.50').merchant).toBe('Corner Cafe');
    expect(run('Latte  3.50\nCorner Cafe\nDate: 2024-05-01\nTotal  USD 3.50').merchant).toBe('Corner Cafe');
    expect(run('Latte  USD 4\nCorner Cafe\nDate: 2024-05-01\nTotal  USD 4').merchant).toBe('Corner Cafe');
  });

  it('does not take a bare number as a line item amount when amounts have decimals', () => {
    const r = run('Studio 54\nDate: 2024-05-01\nCoffee  $3.50\nTable 12\nTotal  $3.50');
    expect(r.line_items).toHaveLength(1);
  });

  it('does not read an ambiguous day/month date', () => {
    expect(run('Shop\nDate: 03/04/2024\nTotal $1.00').purchase_date).toBeNull();
    expect(run('Shop\nDate: 14/03/2024\nTotal $1.00').purchase_date).toBe('2024-03-14');
    expect(run('Shop\nDate: 03/14/2024\nTotal $1.00').purchase_date).toBe('2024-03-14');
  });

  it('rejects impossible dates and accepts a leap day', () => {
    expect(parseDate('2023-02-30')).toBeNull();
    expect(parseDate('2024-02-29')?.iso).toBe('2024-02-29');
    expect(parseDate('Dec 31, 2023')?.iso).toBe('2023-12-31');
    expect(parseDate('5 September 2024')?.iso).toBe('2024-09-05');
  });

  it('sums separate tax lines and prefers an explicit total tax line', () => {
    const base = 'Shop\nDate: 2024-01-05\nItem A  $10.00\n';
    expect(run(`${base}GST  $0.50\nPST  $0.70\nTotal  $11.20`).tax_minor).toBe(120);
    expect(run(`${base}GST  $0.50\nPST  $0.70\nTotal Tax  $1.20\nTotal  $11.20`).tax_minor).toBe(120);
  });

  it('keeps the sign of a negative labelled amount and drops a lone separator dash', () => {
    const base = 'Shop\nDate: 2024-01-05\nItem A  $10.00\n';
    expect(run(`${base}Total: -$10.00`).total_minor).toBe(-1000);
    expect(run(`${base}Total  (10.00)`).total_minor).toBe(-1000);
    expect(run(`${base}Total - $10.00`).total_minor).toBe(1000);
    expect(run(`${base}Total ---- $10.00`).total_minor).toBe(1000);
  });

  it('reads tip', () => {
    const r = run('Diner\nDate: 2024-01-05\nBurger  $10.00\nTip  $2.00\nTotal  $12.00');
    expect(r.tip_minor).toBe(200);
  });

  it('skips a positive discount line instead of guessing its sign', () => {
    const r = run('Shop\nDate: 2024-01-05\nItem A  $10.00\nDiscount  $2.00\nTotal  $8.00');
    expect(r.line_items.map((i) => i.description)).toEqual(['Item A']);
  });

  it('ignores total-looking lines that are not amounts', () => {
    const r = run('Shop\nDate: 2024-01-05\nItem A  $10.00\nTotal items: 1\nTotal  $10.00');
    expect(r.total_minor).toBe(1000);
  });

  describe('return and warranty terms', () => {
    const doc = (extra: string): ParsedReceipt =>
      run(`Shop\nDate: 2024-01-05\nItem A  $10.00\nTotal  $10.00\n${extra}`);

    it('is unprinted when the document says nothing', () => {
      const r = doc('');
      expect(r.return_term).toEqual({ source: 'unprinted' });
      expect(r.warranty_term).toEqual({ source: 'unprinted' });
    });

    it('is standard when the document says so without a number', () => {
      const r = doc('Standard return policy applies.\nStandard manufacturer warranty.');
      expect(r.return_term).toEqual({ source: 'standard' });
      expect(r.warranty_term).toEqual({ source: 'standard' });
    });

    it('is none for final sale and no warranty', () => {
      const r = doc('All sales final. Sold as-is.');
      expect(r.return_term).toEqual({ source: 'none' });
      expect(r.warranty_term).toEqual({ source: 'none' });
    });

    it('does not mix a warranty term into the return window or the reverse', () => {
      const r = doc('1 year warranty, return within 30 days');
      expect(r.warranty_term).toEqual({ source: 'printed', term: { value: 1, unit: 'years' } });
      expect(r.return_term).toEqual({ source: 'printed', term: { value: 30, unit: 'days' } });
    });

    it('reads 30-day wording, weeks as days, and number words', () => {
      expect(doc('30-day return policy').return_term).toEqual({
        source: 'printed',
        term: { value: 30, unit: 'days' },
      });
      expect(doc('Return window: 2 weeks').return_term).toEqual({
        source: 'printed',
        term: { value: 14, unit: 'days' },
      });
      expect(doc('Two year warranty').warranty_term).toEqual({
        source: 'printed',
        term: { value: 2, unit: 'years' },
      });
      expect(doc('Warranty: 24 months').warranty_term).toEqual({
        source: 'printed',
        term: { value: 24, unit: 'months' },
      });
    });

    it('treats "no returns after 30 days" as a printed 30-day term', () => {
      expect(doc('No returns after 30 days').return_term).toEqual({
        source: 'printed',
        term: { value: 30, unit: 'days' },
      });
    });

    it('rejects a printed term above the limit: no deadline, and the provenance says why', () => {
      const cases: [string, 'return_term' | 'warranty_term'][] = [
        ['101 year warranty', 'warranty_term'],
        ['Warranty: 1201 months', 'warranty_term'],
        ['Warranty: 40000 days', 'warranty_term'],
        ['Return window: 6000 weeks', 'return_term'], // 42000 days
        ['99999-day return policy', 'return_term'],
      ];
      for (const [text, field] of cases) {
        const r = doc(text);
        expect(r[field], text).toEqual({ source: 'none' });
        expect(r.provenance, text).toContainEqual(expect.objectContaining({ field, note: 'term_out_of_range' }));
      }
    });

    it('accepts a printed term exactly at the limit', () => {
      expect(doc('100 year warranty').warranty_term).toEqual({ source: 'printed', term: { value: 100, unit: 'years' } });
      expect(doc('Warranty: 1200 months').warranty_term).toEqual({ source: 'printed', term: { value: 1200, unit: 'months' } });
      expect(doc('Warranty: 36500 days').warranty_term).toEqual({ source: 'printed', term: { value: 36500, unit: 'days' } });
    });

    it('keeps the parser limits equal to the deadlines module limits', () => {
      expect(TERM_LIMITS).toEqual({ days: MAX_TERM_DAYS, months: MAX_TERM_MONTHS, years: MAX_TERM_YEARS });
    });

    it('treats a lifetime warranty as no dated deadline', () => {
      const r = doc('Lifetime limited warranty');
      expect(r.warranty_term).toEqual({ source: 'none' });
      expect(r.provenance).toContainEqual(
        expect.objectContaining({ field: 'warranty_term', note: 'lifetime_warranty' }),
      );
    });
  });
});

describe('provenance', () => {
  it('discards a value whose source is not a substring of the document', () => {
    const t = new ProvenanceTracker('Total $5.00');
    expect(t.accept('total_minor', 500, 'Total $5.00')).toBe(500);
    expect(t.accept('tax_minor', 40, 'Tax $0.40')).toBeNull();
    expect(t.accept('tip_minor', 40, '')).toBeNull();
    expect(t.entries.map((e) => e.field)).toEqual(['total_minor']);
  });

  it('discardUnsourced drops unsourced fields and downgrades unsourced terms to none', () => {
    const parsed: ParsedReceipt = {
      merchant: 'Shop',
      purchase_date: '2024-01-01',
      currency: 'USD',
      minor_unit_exponent: 2,
      line_items: [
        { description: 'A', quantity: 1, amount_minor: 100 },
        { description: 'B', quantity: 1, amount_minor: 200 },
      ],
      tax_minor: 10,
      tip_minor: null,
      total_minor: 310,
      return_term: { source: 'printed', term: { value: 30, unit: 'days' } },
      warranty_term: { source: 'unprinted' },
      is_recurring: false,
      review_reasons: [],
      provenance: [
        { field: 'merchant', source: 'Shop' },
        { field: 'total_minor', source: 'Total 3.10' },
        { field: 'line_items[1]', source: 'B 2.00' },
      ],
    };
    const out = discardUnsourced(parsed);
    expect(out.merchant).toBe('Shop');
    expect(out.purchase_date).toBeNull();
    expect(out.tax_minor).toBeNull();
    expect(out.total_minor).toBe(310);
    expect(out.line_items).toEqual([{ description: 'B', quantity: 1, amount_minor: 200 }]);
    expect(out.return_term).toEqual({ source: 'none' });
    expect(out.warranty_term).toEqual({ source: 'unprinted' });
    expect(parsed.line_items).toHaveLength(2); // input is not mutated
  });
});

describe('template registry', () => {
  const stub = (name: string, merchant: string | null, total: number | null): ReceiptTemplate => ({
    name,
    parse: (text) => ({
      ...genericPos.parse(text),
      merchant,
      total_minor: total,
      provenance: [
        ...(merchant ? [{ field: 'merchant', source: text.slice(0, 1) }] : []),
        ...(total !== null ? [{ field: 'total_minor', source: text.slice(0, 1) }] : []),
      ],
    }),
  });

  it('registers genericPos last, as the fallback that always applies', () => {
    expect(TEMPLATES[TEMPLATES.length - 1]).toBe(genericPos);
    expect(genericPos.applies).toBeUndefined();
  });

  it('picks the highest confidence', () => {
    const out = parseReceipt('x', {}, [stub('low', null, 100), stub('high', 'M', 100)]);
    expect(out.template).toBe('high');
  });

  it('breaks a tie in favour of the earlier template', () => {
    const out = parseReceipt('x', {}, [stub('first', 'M', 100), stub('second', 'M', 100)]);
    expect(out.template).toBe('first');
  });

  it('throws on an empty registry', () => {
    expect(() => parseReceipt('x', {}, [])).toThrow(RangeError);
  });
});
