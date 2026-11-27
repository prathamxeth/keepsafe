import { describe, expect, it } from 'vitest';
import { computeConfidence } from '@/lib/extraction/confidence';
import type { ExtractedReceipt } from '@/lib/extraction/types';
import { validateExtraction } from '@/lib/extraction/validate';

/** A balanced receipt: 1000 + 500 + tax 120 + tip 80 = 1700. */
function baseReceipt(over: Partial<ExtractedReceipt> = {}): ExtractedReceipt {
  return {
    merchant: 'Corner Cafe',
    purchase_date: '2024-02-29',
    currency: 'USD',
    minor_unit_exponent: 2,
    line_items: [
      { description: 'Coffee beans', quantity: 1, amount_minor: 1000 },
      { description: 'Mug', quantity: 1, amount_minor: 500 },
    ],
    tax_minor: 120,
    tip_minor: 80,
    total_minor: 1700,
    return_window: null,
    warranty: null,
    is_recurring: false,
    extraction_method: 'deterministic',
    confidence: 0,
    needs_review: false,
    review_reasons: [],
    ...over,
  };
}

function ok(input: unknown) {
  const result = validateExtraction(input);
  if (result.status !== 'ok') throw new Error(`expected ok, got failed: ${result.reasons.join('; ')}`);
  return result;
}

describe('validateExtraction: structural failures', () => {
  it('rejects a float amount', () => {
    const input = baseReceipt({ line_items: [{ description: 'x', quantity: 1, amount_minor: 10.5 }] });
    const result = validateExtraction(input);
    expect(result.status).toBe('failed');
    if (result.status === 'failed') {
      expect(result.reasons.length).toBeGreaterThan(0);
      expect(result.reasons[0]).toContain('line_items.0.amount_minor');
    }
  });

  it('rejects an impossible calendar date', () => {
    expect(validateExtraction(baseReceipt({ purchase_date: '2023-02-30' })).status).toBe('failed');
    expect(validateExtraction(baseReceipt({ purchase_date: '2023-02-29' })).status).toBe('failed');
  });

  it('accepts a real leap-day date', () => {
    expect(validateExtraction(baseReceipt({ purchase_date: '2024-02-29' })).status).toBe('ok');
  });

  it('rejects a non-ISO currency', () => {
    expect(validateExtraction(baseReceipt({ currency: 'usd' })).status).toBe('failed');
    expect(validateExtraction(baseReceipt({ currency: 'US' })).status).toBe('failed');
    expect(validateExtraction(baseReceipt({ currency: 'DOLLAR' })).status).toBe('failed');
  });

  it('rejects an unknown key', () => {
    const result = validateExtraction({ ...baseReceipt(), surprise: true });
    expect(result.status).toBe('failed');
  });

  it('rejects a currency without an exponent', () => {
    expect(validateExtraction(baseReceipt({ minor_unit_exponent: null })).status).toBe('failed');
  });

  it('returns at most 5 reasons for a badly broken input', () => {
    const result = validateExtraction({ nonsense: 1 });
    expect(result.status).toBe('failed');
    if (result.status === 'failed') {
      expect(result.reasons.length).toBeLessThanOrEqual(5);
      expect(result.issues.length).toBeGreaterThan(0);
    }
  });
});

describe('validateExtraction: semantic failures', () => {
  it('leaves a clean, balanced receipt unflagged with confidence 100', () => {
    const result = ok(baseReceipt());
    expect(result.receipt.needs_review).toBe(false);
    expect(result.receipt.review_reasons).toEqual([]);
    expect(result.receipt.confidence).toBe(100);
    expect(result.balance_delta_minor).toBe(0);
  });

  it('keeps every extracted value unchanged when a semantic rule fails', () => {
    const input = baseReceipt({ total_minor: 1750 }); // delta 50
    const result = ok(input);
    const { confidence: _c, needs_review: _n, review_reasons: _r, ...before } = input;
    const { confidence: _c2, needs_review: _n2, review_reasons: _r2, ...after } = result.receipt;
    expect(after).toEqual(before);
    expect(result.receipt.needs_review).toBe(true);
  });

  it('does not mutate its input', () => {
    const input = baseReceipt({ total_minor: 1750 });
    const snapshot = structuredClone(input);
    validateExtraction(input);
    expect(input).toEqual(snapshot);
  });

  it('adds balance_mismatch with the measured delta when the total is off by more than 1', () => {
    const result = ok(baseReceipt({ total_minor: 1750 }));
    expect(result.receipt.review_reasons).toContain('balance_mismatch');
    expect(result.receipt.needs_review).toBe(true);
    expect(result.balance_delta_minor).toBe(50);
    expect(result.receipt.review_reasons).not.toContain('tax_or_tip_unreadable');
  });

  it('reports a negative delta unrounded', () => {
    const result = ok(baseReceipt({ total_minor: 1690 }));
    expect(result.balance_delta_minor).toBe(-10);
    expect(result.receipt.review_reasons).toContain('balance_mismatch');
  });

  it.each([
    ['tax', { tax_minor: null }],
    ['tip', { tip_minor: null }],
  ] as const)('adds tax_or_tip_unreadable when %s is null and the balance fails', (_name, over) => {
    const result = ok(baseReceipt({ ...over, total_minor: 1750 }));
    expect(result.receipt.review_reasons).toContain('balance_mismatch');
    expect(result.receipt.review_reasons).toContain('tax_or_tip_unreadable');
  });

  it('does not add tax_or_tip_unreadable when tax is null but the balance holds', () => {
    // 1000 + 500 + tip 80 = 1580; tax null counts as 0.
    const result = ok(baseReceipt({ tax_minor: null, total_minor: 1580 }));
    expect(result.receipt.review_reasons).toEqual([]);
    expect(result.receipt.needs_review).toBe(false);
  });

  it.each([-1, 0, 1])('treats a delta of %i as balanced', (e) => {
    const result = ok(baseReceipt({ total_minor: 1700 + e }));
    expect(result.balance_delta_minor).toBe(e);
    expect(result.receipt.review_reasons).not.toContain('balance_mismatch');
    expect(result.receipt.needs_review).toBe(false);
  });

  it.each([-2, 2])('flags a delta of %i as balance_mismatch', (e) => {
    const result = ok(baseReceipt({ total_minor: 1700 + e }));
    expect(result.balance_delta_minor).toBe(e);
    expect(result.receipt.review_reasons).toContain('balance_mismatch');
  });

  it('flags missing merchant, date and currency without touching other values', () => {
    const result = ok(
      baseReceipt({ merchant: null, purchase_date: null, currency: null, minor_unit_exponent: null }),
    );
    expect(result.receipt.review_reasons).toEqual(
      expect.arrayContaining(['missing_merchant', 'missing_purchase_date', 'missing_currency']),
    );
    expect(result.receipt.needs_review).toBe(true);
    expect(result.receipt.total_minor).toBe(1700);
  });

  it('adds low_confidence when the score is below the threshold', () => {
    const result = validateExtraction(
      baseReceipt({ merchant: null, purchase_date: null }),
      { confidenceThreshold: 80 },
    );
    expect(result.status).toBe('ok');
    if (result.status === 'ok') {
      expect(result.receipt.confidence).toBe(60);
      expect(result.receipt.review_reasons).toContain('low_confidence');
    }
  });

  it('does not repeat a reason the extractor already supplied', () => {
    const result = ok(baseReceipt({ total_minor: 1750, review_reasons: ['balance_mismatch'] }));
    expect(result.receipt.review_reasons.filter((r) => r === 'balance_mismatch')).toHaveLength(1);
  });
});

describe('validateExtraction: null total', () => {
  it('passes the schema and is flagged total_unreadable with confidence 0', () => {
    const result = ok(baseReceipt({ total_minor: null }));
    expect(result.receipt.total_minor).toBeNull();
    expect(result.receipt.needs_review).toBe(true);
    expect(result.receipt.review_reasons).toContain('total_unreadable');
    expect(result.receipt.confidence).toBe(0);
    expect(result.balance_delta_minor).toBe(0);
  });

  it('skips the balance reasons even when tax and tip are null and items are present', () => {
    const result = ok(baseReceipt({ total_minor: null, tax_minor: null, tip_minor: null }));
    expect(result.receipt.review_reasons).toContain('total_unreadable');
    expect(result.receipt.review_reasons).not.toContain('balance_mismatch');
    expect(result.receipt.review_reasons).not.toContain('tax_or_tip_unreadable');
    expect(result.receipt.review_reasons).not.toContain('low_confidence');
  });

  it('skips the balance reasons when there are no line items', () => {
    const result = ok(baseReceipt({ total_minor: null, line_items: [], tax_minor: null, tip_minor: null }));
    expect(result.receipt.review_reasons).not.toContain('balance_mismatch');
    expect(result.balance_delta_minor).toBe(0);
  });
});

describe('computeConfidence', () => {
  it('scores a complete balanced receipt 100', () => {
    expect(computeConfidence(baseReceipt())).toBe(100);
  });

  it('adds 20 for a balanced receipt and nothing for an unbalanced one', () => {
    expect(computeConfidence(baseReceipt({ total_minor: 1701 }))).toBe(100);
    expect(computeConfidence(baseReceipt({ total_minor: 1702 }))).toBe(80);
  });

  it('scores each missing field as the table says', () => {
    expect(computeConfidence(baseReceipt({ merchant: null }))).toBe(80);
    expect(computeConfidence(baseReceipt({ purchase_date: null }))).toBe(80);
    expect(computeConfidence(baseReceipt({ currency: null, minor_unit_exponent: null }))).toBe(95);
    // No line items: -10, and the sum is 200, so the total 1700 is also off: -20.
    expect(computeConfidence(baseReceipt({ line_items: [] }))).toBe(70);
  });

  it('returns 0 for a null total, whatever the other fields hold', () => {
    expect(computeConfidence(baseReceipt({ total_minor: null }))).toBe(0);
    expect(computeConfidence(baseReceipt({ total_minor: null, tax_minor: null, tip_minor: null }))).toBe(0);
    expect(computeConfidence(baseReceipt({ total_minor: null, line_items: [] }))).toBe(0);
    expect(
      computeConfidence(
        baseReceipt({
          total_minor: null,
          merchant: null,
          purchase_date: null,
          currency: null,
          minor_unit_exponent: null,
        }),
      ),
    ).toBe(0);
  });
});
