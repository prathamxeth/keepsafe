// Feature: papertrail, Property 2: Leap-year and month-end deadline accuracy
// **Validates: Requirements 2.2**
//
// The oracle below is test code only. It steps one day or one month at a time against its own
// days-in-month table. It shares nothing with lib/deadlines, which uses day-number arithmetic.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  addDays,
  addMonths,
  addTerm,
  addYears,
  daysBetween,
  fromDayNumber,
  isLeapYear,
  parseDateOnly,
  toDayNumber,
  type DateOnly,
  type Term,
} from '@/lib/deadlines';

// ---------------------------------------------------------------------------
// Oracle
// ---------------------------------------------------------------------------
interface Ymd {
  y: number;
  m: number;
  d: number;
}
const TABLE = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const leap = (y: number): boolean => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const dim = (y: number, m: number): number => (m === 2 && leap(y) ? 29 : TABLE[m - 1]);
const parse = (s: string): Ymd => ({ y: +s.slice(0, 4), m: +s.slice(5, 7), d: +s.slice(8, 10) });
const show = ({ y, m, d }: Ymd): string => `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

function oracleStepDay(v: Ymd, dir: 1 | -1): Ymd {
  let { y, m, d } = v;
  if (dir === 1) {
    d++;
    if (d > dim(y, m)) {
      d = 1;
      m++;
      if (m > 12) {
        m = 1;
        y++;
      }
    }
  } else {
    d--;
    if (d < 1) {
      m--;
      if (m < 1) {
        m = 12;
        y--;
      }
      d = dim(y, m);
    }
  }
  return { y, m, d };
}

function oracleAddDays(s: string, n: number): string {
  let v = parse(s);
  for (let i = 0; i < Math.abs(n); i++) v = oracleStepDay(v, n >= 0 ? 1 : -1);
  return show(v);
}

/** Moves the month one step at a time, then clamps the day once at the end. */
function oracleAddMonths(s: string, n: number): string {
  const v = parse(s);
  let { y, m } = v;
  for (let i = 0; i < Math.abs(n); i++) {
    if (n >= 0) {
      m++;
      if (m > 12) {
        m = 1;
        y++;
      }
    } else {
      m--;
      if (m < 1) {
        m = 12;
        y--;
      }
    }
  }
  return show({ y, m, d: Math.min(v.d, dim(y, m)) });
}

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------
const date: fc.Arbitrary<DateOnly> = fc
  .record({ y: fc.integer({ min: 1900, max: 2200 }), m: fc.integer({ min: 1, max: 12 }) })
  .chain(({ y, m }) => fc.integer({ min: 1, max: dim(y, m) }).map((d) => show({ y, m, d })));
/** Dates that sit on the edges: month ends, Feb 28/29, Dec 31 and Jan 1. */
const edgeDate: fc.Arbitrary<DateOnly> = fc
  .record({ y: fc.integer({ min: 1900, max: 2200 }), m: fc.integer({ min: 1, max: 12 }), pick: fc.constantFrom('first', 'last', 'beforeLast') })
  .map(({ y, m, pick }) => show({ y, m, d: pick === 'first' ? 1 : pick === 'last' ? dim(y, m) : dim(y, m) - 1 }));
const anyDate = fc.oneof(date, edgeDate);
const dayOffset = fc.integer({ min: -1500, max: 1500 });
const monthOffset = fc.integer({ min: -240, max: 240 });
const term: fc.Arbitrary<Term> = fc.oneof(
  fc.record({ value: fc.integer({ min: 1, max: 1500 }), unit: fc.constant('days' as const) }),
  fc.record({ value: fc.integer({ min: 1, max: 240 }), unit: fc.constant('months' as const) }),
  fc.record({ value: fc.integer({ min: 1, max: 20 }), unit: fc.constant('years' as const) }),
);

const isValid = (s: string): boolean => parseDateOnly(s) !== null;

// ---------------------------------------------------------------------------
// Property 2
// ---------------------------------------------------------------------------
describe('Property 2: leap-year and month-end deadline accuracy', () => {
  it('addDays equals the day-stepping oracle and always returns a real calendar date', () => {
    fc.assert(
      fc.property(anyDate, dayOffset, (p, n) => {
        const r = addDays(p, n);
        expect(r).toBe(oracleAddDays(p, n));
        expect(isValid(r)).toBe(true);
      }),
    );
  });

  it('addMonths equals the month-stepping oracle (day clamped once) and returns a real date', () => {
    fc.assert(
      fc.property(anyDate, monthOffset, (p, n) => {
        const r = addMonths(p, n);
        expect(r).toBe(oracleAddMonths(p, n));
        expect(isValid(r)).toBe(true);
      }),
    );
  });

  it('addYears equals 12 * n months of the oracle and returns a real date', () => {
    fc.assert(
      fc.property(anyDate, fc.integer({ min: -20, max: 20 }), (p, n) => {
        const r = addYears(p, n);
        expect(r).toBe(oracleAddMonths(p, 12 * n));
        expect(isValid(r)).toBe(true);
      }),
    );
  });

  it('is monotonic: n <= m implies addDays(p, n) <= addDays(p, m), and the same for months', () => {
    fc.assert(
      fc.property(anyDate, dayOffset, dayOffset, (p, a, b) => {
        const [n, m] = a <= b ? [a, b] : [b, a];
        expect(addDays(p, n) <= addDays(p, m)).toBe(true); // ISO dates sort as strings
      }),
    );
    fc.assert(
      fc.property(anyDate, monthOffset, monthOffset, (p, a, b) => {
        const [n, m] = a <= b ? [a, b] : [b, a];
        expect(addMonths(p, n) <= addMonths(p, m)).toBe(true);
      }),
    );
  });

  it('daysBetween(p, addDays(p, n)) === n', () => {
    fc.assert(
      fc.property(anyDate, dayOffset, (p, n) => {
        expect(daysBetween(p, addDays(p, n))).toBe(n);
      }),
    );
  });

  it('addDays(p, daysBetween(p, addTerm(p, t))) === addTerm(p, t), so a stored day count reproduces the date', () => {
    fc.assert(
      fc.property(anyDate, term, (p, t) => {
        const deadline = addTerm(p, t);
        expect(isValid(deadline)).toBe(true);
        expect(addDays(p, daysBetween(p, deadline))).toBe(deadline);
        expect(deadline > p).toBe(true); // a term of at least one unit moves forward
      }),
    );
  });

  it('fromDayNumber(toDayNumber(p)) === p, and consecutive dates differ by one day number', () => {
    fc.assert(
      fc.property(anyDate, (p) => {
        expect(fromDayNumber(toDayNumber(p))).toBe(p);
        expect(toDayNumber(addDays(p, 1)) - toDayNumber(p)).toBe(1);
      }),
    );
  });

  it('a clamped month end is applied once: p + 2 months is not p + 1 month + 1 month when the day clamps', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1900, max: 2200 }), (y) => {
        const p = `${String(y).padStart(4, '0')}-01-31`;
        expect(addMonths(p, 2)).toBe(`${String(y).padStart(4, '0')}-03-31`);
        expect(addMonths(addMonths(p, 1), 1)).toBe(`${String(y).padStart(4, '0')}-03-${leap(y) ? '29' : '28'}`);
      }),
    );
  });

  it('isLeapYear equals the Gregorian rule for every year in range', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 9999 }), (y) => isLeapYear(y) === leap(y)));
  });

  describe('fixed examples from the design', () => {
    it.each([
      ['2024-01-31', 1, '2024-02-29'],
      ['2023-01-31', 1, '2023-02-28'],
      ['2023-12-31', 1, '2024-01-31'],
      ['2024-02-29', 12, '2025-02-28'],
    ])('%s + %i month(s) = %s', (p, n, expected) => {
      expect(addMonths(p, n)).toBe(expected);
    });

    it('years: 2024-02-29 + 1 year = 2025-02-28, + 4 years = 2028-02-29', () => {
      expect(addYears('2024-02-29', 1)).toBe('2025-02-28');
      expect(addYears('2024-02-29', 4)).toBe('2028-02-29');
    });

    it('2023-12-31 + 1 day = 2024-01-01, and 2024-02-28 + 1 day = 2024-02-29', () => {
      expect(addDays('2023-12-31', 1)).toBe('2024-01-01');
      expect(addDays('2024-02-28', 1)).toBe('2024-02-29');
      expect(addDays('2023-02-28', 1)).toBe('2023-03-01');
    });

    it('isLeapYear(1900) is false, (2000) is true, (2100) is false', () => {
      expect(isLeapYear(1900)).toBe(false);
      expect(isLeapYear(2000)).toBe(true);
      expect(isLeapYear(2100)).toBe(false);
    });
  });
});
