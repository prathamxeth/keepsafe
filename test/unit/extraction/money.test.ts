import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CURRENCY_EXPONENTS,
  exponentFor,
  formatMoney,
  formatMoneyCode,
  parseMoney,
  resolveCurrency,
} from '@/lib/extraction/money';
import { parseReceipt } from '@/lib/extraction/parsers';

// Validates: Requirements 2.1

describe('parseMoney', () => {
  describe('plain amounts and padding', () => {
    it.each([
      ['12.50', 2, 1250],
      ['$12.50', 2, 1250],
      ['12', 2, 1200],
      ['5.5', 2, 550],
      ['0.07', 2, 7],
      ['0.29', 2, 29], // a float parse would give 28.999999999999996
      ['19.99', 2, 1999],
      ['0', 2, 0],
      ['1.25', 3, 1250],
      ['5.12', 3, 5120],
      ['5.123', 2, 512300], // three digits at exponent 2 is grouping
    ])('parseMoney(%j, %i) === %i', (raw, exponent, expected) => {
      expect(parseMoney(raw, exponent)).toBe(expected);
    });

    it('strips ISO codes before or after the amount, and surrounding whitespace', () => {
      expect(parseMoney('USD 12.50', 2)).toBe(1250);
      expect(parseMoney('  12.50 USD ', 2)).toBe(1250);
      expect(parseMoney('€ 12,50', 2)).toBe(1250);
      expect(parseMoney('₹500', 2)).toBe(50000);
    });
  });

  describe('separator rules', () => {
    it.each([
      ['1,299.00', 2, 129900], // comma grouping, dot decimal
      ['1.299,00', 2, 129900], // European: dot grouping, comma decimal
      ['12,50', 2, 1250], // European decimal comma
      ['1,299', 2, 129900], // single separator + 3 digits is grouping at exponent 2
      ['1.299', 2, 129900],
      ['1,234,567', 2, 123456700], // repeated separator is grouping
      ['1.234.567', 2, 123456700],
      ['1,234,567.89', 2, 123456789],
      ['1.234.567,89', 2, 123456789],
      ['1,23,456', 2, 12345600], // Indian grouping
      ['12,34,567.89', 2, 123456789],
      ['1 299.00', 2, 129900], // space before 3 digits is grouping
      ['1.234,567', 3, 1234567],
      ['1,234.567', 3, 1234567],
      ['1,299.000', 3, 1299000],
    ])('parseMoney(%j, %i) === %i', (raw, exponent, expected) => {
      expect(parseMoney(raw, exponent)).toBe(expected);
    });

    it.each([
      ['5.123', 3], // ambiguous: grouping or three decimals
      ['5,123', 3],
      ['1.299', 3],
      ['5.1234', 3], // more fraction digits than the exponent
      ['1,2345', 2],
      ['12.', 2], // trailing separator
      ['12..50', 2], // empty group
      ['1,2,3', 2], // last group is not 3 digits
      ['01,234.00', 2], // leading zero in the first group
      ['1,234.56.78', 2], // two decimal separators
      ['1.234,5678', 3], // fraction longer than the exponent
      ['1 2', 2], // space between digits that is not a 3-digit group
    ])('parseMoney(%j, %i) is null', (raw, exponent) => {
      expect(parseMoney(raw, exponent)).toBeNull();
    });
  });

  describe('zero-exponent currencies (JPY grouping)', () => {
    it.each([
      ['1234', 1234],
      ['1,234', 1234],
      ['1.234', 1234], // at exponent 0 every separator is grouping
      ['1,234,567', 1234567],
      ['¥1,234', 1234],
      ['JPY 12', 12],
    ])('parseMoney(%j, 0) === %i', (raw, expected) => {
      expect(parseMoney(raw, 0)).toBe(expected);
    });

    it.each(['1,23', '12,3456', '1,2345,678', '12.50'])('parseMoney(%j, 0) is null', (raw) => {
      expect(parseMoney(raw, 0)).toBeNull();
    });
  });

  describe('signs', () => {
    it.each([
      ['(12.50)', -1250],
      ['($12.50)', -1250],
      ['-12.50', -1250],
      ['-$12.50', -1250],
      ['12.50-', -1250],
      ['12.50CR', -1250],
      ['12.50 cr', -1250],
      ['$12.50 CR', -1250],
    ])('parseMoney(%j, 2) === %i', (raw, expected) => {
      expect(parseMoney(raw, 2)).toBe(expected);
    });

    it('returns a negative minor unit count for a negative JPY amount', () => {
      expect(parseMoney('(1,234)', 0)).toBe(-1234);
    });

    it.each(['(-12.50)', '-12.50CR', '(12.50)-', '-12.50-'])(
      'two sign markers in %j are ambiguous and give null',
      (raw) => {
        expect(parseMoney(raw, 2)).toBeNull();
      },
    );

    it('returns 0, not -0, for a negative zero', () => {
      const result = parseMoney('(0.00)', 2);
      expect(Object.is(result, 0)).toBe(true);
    });
  });

  describe('safe integer limit and unparseable input', () => {
    it('returns the largest safe integer and null for the next one', () => {
      expect(parseMoney('90071992547409.91', 2)).toBe(Number.MAX_SAFE_INTEGER);
      expect(parseMoney('90071992547409.92', 2)).toBeNull();
    });

    it('returns null for amounts far beyond the safe range', () => {
      expect(parseMoney('999999999999999999', 2)).toBeNull();
      expect(parseMoney('9,007,199,254,740,993', 0)).toBeNull();
    });

    it.each(['', '   ', 'abc', 'USD', '$', '--', 'twelve fifty', '12.50 total', '1e5'])(
      'parseMoney(%j, 2) is null',
      (raw) => {
        expect(parseMoney(raw, 2)).toBeNull();
      },
    );

    it('returns null for a non-string input', () => {
      expect(parseMoney(undefined as unknown as string, 2)).toBeNull();
    });

    it.each([-1, 5, 1.5, Number.NaN])('throws RangeError for exponent %s', (exponent) => {
      expect(() => parseMoney('1', exponent)).toThrow(RangeError);
    });
  });

  describe('integer arithmetic only', () => {
    it('always returns an integer', () => {
      for (const raw of ['0.1', '0.2', '0.3', '1.005', '2.675', '4.35', '1,299.99']) {
        const result = parseMoney(raw, 2);
        expect(Number.isInteger(result)).toBe(true);
      }
    });

    it('does not use float parsing or rounding in money.ts', () => {
      const path = fileURLToPath(new URL('../../../lib/extraction/money.ts', import.meta.url));
      const code = readFileSync(path, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      expect(code).not.toMatch(/parseFloat|toFixed|\bNumber\(|Math\.(round|floor|ceil|trunc|pow)/);
    });
  });
});

describe('formatMoney', () => {
  it.each([
    [123456, 'USD', 2, '$1,234.56'],
    [5, 'USD', 2, '$0.05'],
    [0, 'USD', 2, '$0.00'],
    [-1250, 'USD', 2, '-$12.50'],
    [100000000, 'EUR', 2, '€1,000,000.00'],
    [999, 'GBP', 2, '£9.99'],
    [50000, 'INR', 2, '₹500.00'],
    [1234567, 'JPY', 0, 'JPY 1,234,567'],
    [-5, 'JPY', 0, '-JPY 5'],
    [1250, 'KWD', 3, 'KWD 1.250'],
    [7, 'KWD', 3, 'KWD 0.007'],
    [Number.MAX_SAFE_INTEGER, 'USD', 2, '$90,071,992,547,409.91'],
  ])('formatMoney(%i, %s, %i) === %s', (minor, currency, exponent, expected) => {
    expect(formatMoney(minor, currency, exponent)).toBe(expected);
  });

  it('throws RangeError for a non-safe-integer amount', () => {
    expect(() => formatMoney(1.5, 'USD', 2)).toThrow(RangeError);
    expect(() => formatMoney(Number.NaN, 'USD', 2)).toThrow(RangeError);
    expect(() => formatMoney(Number.MAX_SAFE_INTEGER + 1, 'USD', 2)).toThrow(RangeError);
  });

  it('throws RangeError for a bad exponent or currency code', () => {
    expect(() => formatMoney(1, 'USD', 5)).toThrow(RangeError);
    expect(() => formatMoney(1, 'USD', -1)).toThrow(RangeError);
    expect(() => formatMoney(1, 'USD', 1.5)).toThrow(RangeError);
    expect(() => formatMoney(1, 'usd', 2)).toThrow(RangeError);
    expect(() => formatMoney(1, 'US', 2)).toThrow(RangeError);
  });

  describe('round trip with parseMoney', () => {
    it.each([
      [123456, 'USD', 2],
      [-123456, 'USD', 2],
      [5, 'EUR', 2],
      [50000, 'INR', 2],
      [1234567, 'JPY', 0],
      [-42, 'JPY', 0],
      [1234567, 'KWD', 3],
      [Number.MAX_SAFE_INTEGER, 'USD', 2],
    ])('parseMoney(formatMoney(%i, %s, %i)) returns the input', (minor, currency, exponent) => {
      expect(parseMoney(formatMoney(minor, currency, exponent), exponent)).toBe(minor);
    });

    it('does not round trip exponent-3 values below 1000 whole units (ambiguous)', () => {
      expect(formatMoney(1250, 'KWD', 3)).toBe('KWD 1.250');
      expect(parseMoney('KWD 1.250', 3)).toBeNull();
    });
  });
});

describe('exponentFor and the exponent table', () => {
  it.each([
    ['USD', 2],
    ['EUR', 2],
    ['INR', 2],
    ['JPY', 0],
    ['KRW', 0],
    ['KWD', 3],
    ['BHD', 3],
    ['CLF', 4],
  ])('exponentFor(%s) === %i', (code, expected) => {
    expect(exponentFor(code)).toBe(expected);
  });

  it.each(['XXX', 'usd', '', 'US', 'toString', '__proto__', 'constructor'])(
    'exponentFor(%j) is null',
    (code) => {
      expect(exponentFor(code)).toBeNull();
    },
  );

  it('freezes the table so it cannot change at runtime', () => {
    expect(Object.isFrozen(CURRENCY_EXPONENTS)).toBe(true);
  });
});

describe('resolveCurrency', () => {
  describe('symbols', () => {
    it.each([
      ['Total $12.50', 'USD', 2],
      ['Total €12,50', 'EUR', 2],
      ['Total £12.50', 'GBP', 2],
      ['Total ₹1,250.00', 'INR', 2],
      ['US$12.50', 'USD', 2],
    ])('%j resolves to %s', (text, currency, exponent) => {
      expect(resolveCurrency(text)).toEqual({
        currency,
        minor_unit_exponent: exponent,
        review_reasons: [],
      });
    });
  });

  describe('explicit ISO code wins', () => {
    it('resolves $ with CAD in the same document to CAD', () => {
      const result = resolveCurrency('Subtotal $40.00\nTotal $45.20 CAD');
      expect(result).toEqual({ currency: 'CAD', minor_unit_exponent: 2, review_reasons: [] });
    });

    it('resolves $ with a "Currency: AUD" label to AUD', () => {
      expect(resolveCurrency('Total: $20.00\nCurrency: AUD').currency).toBe('AUD');
    });

    it('accepts the code before the amount and a lowercase label', () => {
      expect(resolveCurrency('NZD $15.00').currency).toBe('NZD');
      expect(resolveCurrency('currency: eur').currency).toBe('EUR');
    });

    it('lets a code override a different symbol', () => {
      expect(resolveCurrency('€10.00 USD').currency).toBe('USD');
    });

    it('uses the exponent from the table for the code', () => {
      expect(resolveCurrency('Total JPY 1,000').minor_unit_exponent).toBe(0);
      expect(resolveCurrency('Total KWD 1.250').minor_unit_exponent).toBe(3);
    });

    it('ignores uppercase words that are not next to an amount', () => {
      expect(resolveCurrency('ALL SALES FINAL\nTotal $5.00').currency).toBe('USD');
    });
  });

  describe('ambiguous currency', () => {
    it.each(['Total ¥1,000', 'Total ￥1,000'])('%j gives currency_ambiguous with no currency', (text) => {
      expect(resolveCurrency(text)).toEqual({
        currency: null,
        minor_unit_exponent: null,
        review_reasons: ['currency_ambiguous'],
      });
    });

    it('lets an explicit code resolve ¥', () => {
      expect(resolveCurrency('¥1,000 JPY')).toEqual({
        currency: 'JPY',
        minor_unit_exponent: 0,
        review_reasons: [],
      });
    });

    it('flags two different explicit codes', () => {
      expect(resolveCurrency('USD 10.00 and EUR 5.00').review_reasons).toEqual([
        'currency_ambiguous',
      ]);
    });

    it('flags mixed symbols', () => {
      const result = resolveCurrency('$5.00 and €5.00');
      expect(result.currency).toBeNull();
      expect(result.review_reasons).toEqual(['currency_ambiguous']);
    });

    it('flags a prefixed dollar sign such as C$', () => {
      expect(resolveCurrency('Total C$12.50').review_reasons).toEqual(['currency_ambiguous']);
    });
  });

  describe('missing currency', () => {
    it.each(['Total 12.50', '', 'Currency: XXX 5'])('%j gives missing_currency', (text) => {
      expect(resolveCurrency(text)).toEqual({
        currency: null,
        minor_unit_exponent: null,
        review_reasons: ['missing_currency'],
      });
    });
  });

  it('flags an unparseable labelled tax amount with amount_unparseable', () => {
    const result = parseReceipt('Cafe\nDate: 2024-05-01\nCoffee  $3.50\nTax: $1.2.3.4\nTotal: $3.50').parsed;
    expect(result.tax_minor).toBeNull();
    expect(result.review_reasons).toContain('amount_unparseable');
  });
});

describe('formatMoneyCode', () => {
  it('always prefixes the ISO code, groups the whole part, and keeps the sign in front', () => {
    expect(formatMoneyCode(129900, 'USD', 2)).toBe('USD 1,299.00');
    expect(formatMoneyCode(-500, 'USD', 2)).toBe('-USD 5.00');
    expect(formatMoneyCode(156949, 'EUR', 2)).toBe('EUR 1,569.49');
    expect(formatMoneyCode(1848, 'JPY', 0)).toBe('JPY 1,848');
    expect(formatMoneyCode(2570500, 'KWD', 3)).toBe('KWD 2,570.500');
    expect(formatMoneyCode(5, 'GBP', 2)).toBe('GBP 0.05');
  });
  it('is read back unchanged by parseMoney', () => {
    for (const [n, c, e] of [[129900, 'USD', 2], [1848, 'JPY', 0], [2570500, 'KWD', 3], [-500, 'EUR', 2]] as const) {
      expect(parseMoney(formatMoneyCode(n, c, e), e)).toBe(n);
    }
  });
});
