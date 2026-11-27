import { describe, expect, it } from 'vitest';
import { parseQuestion, singular } from '@/lib/ask/parseQuestion';

const TODAY = '2024-06-15';

const parse = (q: string) => parseQuestion(q, TODAY);

describe('parseQuestion intent', () => {
  it('recognizes warranty, return, total, price hike and find intents', () => {
    expect(parse('When does my headphones warranty expire?').intent).toBe('warranty_expiry');
    expect(parse('What is my refund deadline?').intent).toBe('return_deadline');
    expect(parse('How much did I spend?').intent).toBe('total_spent');
    expect(parse('Did the price increase?').intent).toBe('price_hike');
    expect(parse('Find my headphones').intent).toBe('find');
  });

  it('does not let a generic total word steal an explicit price-hike phrase', () => {
    expect(parse('How much did my price go up?').intent).toBe('price_hike');
  });
});

describe('parseQuestion date ranges', () => {
  it('resolves this and last month and year from the injected today', () => {
    expect(parse('total spent this month').dateRange).toEqual({ from: '2024-06-01', to: '2024-06-30' });
    expect(parse('total spent last month').dateRange).toEqual({ from: '2024-05-01', to: '2024-05-31' });
    expect(parse('total spent this year').dateRange).toEqual({ from: '2024-01-01', to: '2024-12-31' });
    expect(parse('total spent last year').dateRange).toEqual({ from: '2023-01-01', to: '2023-12-31' });
  });

  it('resolves named months, including abbreviations, leap February and year boundaries', () => {
    expect(parse('what did I spend in March 2024').dateRange).toEqual({ from: '2024-03-01', to: '2024-03-31' });
    expect(parse('what did I spend in feb 2024').dateRange).toEqual({ from: '2024-02-01', to: '2024-02-29' });
    expect(parse('what did I spend in Dec 2023').dateRange).toEqual({ from: '2023-12-01', to: '2023-12-31' });
    expect(parse('what did I spend during 2022').dateRange).toEqual({ from: '2022-01-01', to: '2022-12-31' });
  });

  it('resolves one ISO date and an inclusive ISO range, sorting reversed endpoints', () => {
    expect(parse('receipts on 2024-03-14').dateRange).toEqual({ from: '2024-03-14', to: '2024-03-14' });
    expect(parse('receipts between 2024-06-15 and 2024-01-01').dateRange).toEqual({ from: '2024-01-01', to: '2024-06-15' });
  });

  it('leaves an impossible ISO date unparsed and rejects an invalid today', () => {
    expect(parse('receipts on 2024-02-30').dateRange).toBeNull();
    expect(() => parseQuestion('anything', '2024-02-30')).toThrow(RangeError);
  });
});

describe('parseQuestion amount bounds', () => {
  it('parses over, under, at least, at most and exclusive/inclusive semantics', () => {
    expect(parse('receipts over $100').amount.min).toMatchObject({ raw: '$100', inclusive: false, e0: 100, e2: 10000, e3: 100000 });
    expect(parse('receipts under EUR 20.50').amount.max).toMatchObject({ raw: 'eur 20.50', inclusive: false, e0: null, e2: 2050, e3: 20500 });
    expect(parse('receipts at least ₹500').amount.min).toMatchObject({ raw: '₹500', inclusive: true, e0: 500, e2: 50000, e3: 500000 });
    expect(parse('receipts at most JPY 1,200').amount.max).toMatchObject({ raw: 'jpy 1,200', inclusive: true, e0: 1200, e2: 120000, e3: null });
  });

  it('parses both bounds and leaves unparseable money out of the filter', () => {
    const f = parse('receipts over $10 and under $100');
    expect(f.amount.min).toMatchObject({ e2: 1000, inclusive: false });
    expect(f.amount.max).toMatchObject({ e2: 10000, inclusive: false });
    expect(parse('receipts over $1.2.3').amount.min).toBeNull();
  });
});

describe('parseQuestion keywords', () => {
  it('removes stop words, keeps at most five, and includes a plural stem', () => {
    const f = parse('find my Sony headphones and warranty receipts from the store');
    expect(f.keywords).toEqual([
      { word: 'sony', variants: ['sony'] },
      { word: 'headphones', variants: ['headphones', 'headphone'] },
    ]);
    expect(f.keywords).toHaveLength(2);
    expect(parse('find a b c d e f g h').keywords).toHaveLength(0);
    expect(parse('find alpha beta gamma delta epsilon zeta').keywords.map((k) => k.word)).toEqual(['alpha', 'beta', 'gamma', 'delta', 'epsilon']);
  });

  it('handles common plural forms', () => {
    expect(singular('headphones')).toBe('headphone');
    expect(singular('warranties')).toBe('warranty');
    expect(singular('boxes')).toBe('box');
    expect(singular('dresses')).toBe('dress');
    expect(singular('glass')).toBeNull();
    expect(singular('us')).toBeNull();
  });

  it('normalizes Unicode and punctuation without allowing SQL text to become SQL', () => {
    const f = parse("find Café's 100%; DROP TABLE receipts; --");
    expect(f.keywords.map((k) => k.word)).toEqual(['cafe', '100', 'drop', 'table']);
    expect(f.keywords.every((k) => !k.word.includes('%') && !k.word.includes(';'))).toBe(true);
  });

  it('keeps a bare currency-looking merchant token as a keyword', () => {
    expect(parse('find Aud').keywords).toEqual([{ word: 'aud', variants: ['aud'] }]);
    expect(parse('find USD').keywords).toEqual([{ word: 'usd', variants: ['usd'] }]);
  });

  it('returns an unconstrained find filter for stop-word-only questions', () => {
    const f = parse('what are my receipts?');
    expect(f.intent).toBe('find');
    expect(f.keywords).toEqual([]);
    expect(f.dateRange).toBeNull();
    expect(f.amount).toEqual({ min: null, max: null });
  });
});
