import { afterEach, describe, expect, it } from 'vitest';
import {
  clearVisionProviders,
  getVisionProvider,
  parseVisionOutput,
  registerVisionProvider,
} from '@/lib/extraction/vision';

afterEach(() => clearVisionProviders());

const good = {
  merchant: 'Shop',
  purchase_date: '2024-01-05',
  currency: 'USD',
  minor_unit_exponent: 2,
  line_items: [{ description: 'A', quantity: 1, amount_minor: 1000 }],
  tax_minor: null,
  tip_minor: null,
  total_minor: 1000,
  return_window: null,
  warranty: null,
  is_recurring: false,
  extraction_method: 'vision',
  confidence: 100,
  needs_review: false,
  review_reasons: [],
};

describe('getVisionProvider', () => {
  it('is null when VISION_PROVIDER is unset or empty', () => {
    expect(getVisionProvider({})).toBeNull();
    expect(getVisionProvider({ VISION_PROVIDER: '' })).toBeNull();
  });

  it('returns the registered provider', () => {
    registerVisionProvider('stub', () => ({ name: 'stub', extract: async () => good }));
    expect(getVisionProvider({ VISION_PROVIDER: 'stub' })?.name).toBe('stub');
  });

  it('throws on a name nothing registered, instead of skipping silently', () => {
    expect(() => getVisionProvider({ VISION_PROVIDER: 'typo' })).toThrow(/Invalid VISION_PROVIDER: "typo"/);
  });
});

describe('parseVisionOutput', () => {
  it('accepts a valid object and ignores the provider own metadata and deadlines', () => {
    const r = parseVisionOutput({
      ...good,
      confidence: 100,
      needs_review: false,
      return_window: { days: 30, is_estimated: false },
      warranty: { days: 365, is_estimated: false },
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.receipt).toMatchObject({
        extraction_method: 'vision',
        confidence: 0,
        needs_review: false,
        review_reasons: [],
        return_window: null,
        warranty: null,
        total_minor: 1000,
      });
    }
  });

  it('accepts null for unreadable fields', () => {
    const r = parseVisionOutput({ ...good, merchant: null, total_minor: null, currency: null, minor_unit_exponent: null });
    expect(r.ok).toBe(true);
  });

  it.each([
    ['a non-object', 'text'],
    ['an array', []],
    ['null', null],
    ['an unknown key', { ...good, note: 'hello' }],
    ['a float amount', { ...good, total_minor: 10.5 }],
    ['an impossible date', { ...good, purchase_date: '2023-02-30' }],
    ['a non-ISO currency', { ...good, currency: 'usd' }],
    ['a currency without an exponent', { ...good, minor_unit_exponent: null }],
    ['an exponent that does not match the currency', { ...good, currency: 'JPY', minor_unit_exponent: 2 }],
  ])('rejects %s', (_label, raw) => {
    const r = parseVisionOutput(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reasons.length).toBeGreaterThan(0);
  });
});
