import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RETURN_DAYS,
  DEFAULT_WARRANTY_DAYS,
  MAX_TERM_DAYS,
  MAX_TERM_MONTHS,
  MAX_TERM_YEARS,
  addDays,
  addMonths,
  addTerm,
  addYears,
  computeDeadlines,
  daysBetween,
  daysInMonth,
  fromDayNumber,
  isLeapYear,
  parseDateOnly,
  reminderDate,
  toDayNumber,
  type TermSpec,
} from '@/lib/deadlines';

const none: TermSpec = { source: 'none' };
const unprinted: TermSpec = { source: 'unprinted' };
const standard: TermSpec = { source: 'standard' };
const printed = (value: number, unit: 'days' | 'months' | 'years'): TermSpec => ({ source: 'printed', term: { value, unit } });

describe('computeDeadlines', () => {
  it('printed terms are used exactly and are not estimated', () => {
    const d = computeDeadlines('2024-03-14', printed(14, 'days'), printed(1, 'years'));
    expect(d.return).toEqual({ date: '2024-03-28', days: 14, is_estimated: false });
    expect(d.warranty).toEqual({ date: '2025-03-14', days: 365, is_estimated: false });
  });

  it('standard and unprinted terms use the 30-day and 365-day defaults and are estimated', () => {
    for (const spec of [standard, unprinted]) {
      const d = computeDeadlines('2024-03-14', spec, spec);
      expect(d.return).toEqual({ date: '2024-04-13', days: DEFAULT_RETURN_DAYS, is_estimated: true });
      expect(d.warranty).toEqual({ date: '2025-03-14', days: DEFAULT_WARRANTY_DAYS, is_estimated: true });
    }
    expect(DEFAULT_RETURN_DAYS).toBe(30);
    expect(DEFAULT_WARRANTY_DAYS).toBe(365);
  });

  it('none gives null for that deadline only', () => {
    expect(computeDeadlines('2024-03-14', none, none)).toEqual({ return: null, warranty: null });
    const d = computeDeadlines('2024-03-14', none, printed(2, 'years'));
    expect(d.return).toBeNull();
    expect(d.warranty?.date).toBe('2026-03-14');
  });

  it('a null purchase date gives no deadlines, whatever the terms', () => {
    expect(computeDeadlines(null, printed(30, 'days'), unprinted)).toEqual({ return: null, warranty: null });
  });

  it('the 30-day return window is inclusive: 2024-01-02 gives 2024-02-01', () => {
    expect(computeDeadlines('2024-01-02', unprinted, none).return?.date).toBe('2024-02-01');
  });

  it('a leap-day purchase with a one-year term lands on Feb 28, and the day count reproduces it', () => {
    const w = computeDeadlines('2024-02-29', none, printed(1, 'years')).warranty!;
    expect(w.date).toBe('2025-02-28');
    expect(w.days).toBe(365);
    expect(addDays('2024-02-29', w.days)).toBe(w.date);
  });

  it('a Dec 31 purchase crosses the year end', () => {
    expect(computeDeadlines('2023-12-31', unprinted, none).return?.date).toBe('2024-01-30');
    expect(computeDeadlines('2023-12-31', none, printed(1, 'months')).warranty?.date).toBe('2024-01-31');
  });

  it('Deadline.days round-trips through addDays for every unit', () => {
    for (const spec of [printed(45, 'days'), printed(6, 'months'), printed(2, 'years'), printed(1, 'months')]) {
      for (const purchase of ['2024-01-31', '2023-08-31', '2024-02-29', '2023-12-31']) {
        const w = computeDeadlines(purchase, none, spec).warranty!;
        expect(w.days).toBe(daysBetween(purchase, w.date));
        expect(addDays(purchase, w.days)).toBe(w.date);
      }
    }
  });

  it('computes each deadline once from the purchase date, with no chained clamping', () => {
    // Jan 31 + 2 months is Mar 31. Two chained one-month steps would give Mar 28 or 29.
    expect(computeDeadlines('2023-01-31', none, printed(2, 'months')).warranty?.date).toBe('2023-03-31');
  });

  it('throws RangeError for an invalid purchase date', () => {
    for (const bad of ['2023-02-30', '2024-13-01', '2024-1-1', '', 'tomorrow', '0000-01-01', '10000-01-01']) {
      expect(() => computeDeadlines(bad, unprinted, unprinted), bad).toThrow(RangeError);
    }
  });

  it('throws RangeError for a printed term without a term, or a term out of bounds', () => {
    expect(() => computeDeadlines('2024-01-01', { source: 'printed' }, none)).toThrow(RangeError);
    expect(() => computeDeadlines('2024-01-01', printed(0, 'days'), none)).toThrow(RangeError);
    expect(() => computeDeadlines('2024-01-01', printed(1.5, 'days'), none)).toThrow(RangeError);
    expect(() => computeDeadlines('2024-01-01', printed(MAX_TERM_DAYS + 1, 'days'), none)).toThrow(RangeError);
    expect(() => computeDeadlines('2024-01-01', none, printed(MAX_TERM_MONTHS + 1, 'months'))).toThrow(RangeError);
    expect(() => computeDeadlines('2024-01-01', none, printed(MAX_TERM_YEARS + 1, 'years'))).toThrow(RangeError);
  });

  it('accepts a term exactly at the maximum', () => {
    expect(computeDeadlines('2024-01-01', printed(MAX_TERM_DAYS, 'days'), printed(MAX_TERM_YEARS, 'years')).warranty?.date).toBe('2124-01-01');
    expect(computeDeadlines('2024-01-01', none, printed(MAX_TERM_MONTHS, 'months')).warranty?.date).toBe('2124-01-01');
  });

  it('throws RangeError when the deadline would pass year 9999', () => {
    expect(() => computeDeadlines('9999-12-31', unprinted, none)).toThrow(RangeError);
  });
});

describe('date helpers', () => {
  it('isLeapYear and daysInMonth', () => {
    expect([1900, 2000, 2023, 2024, 2100].map(isLeapYear)).toEqual([false, true, false, true, false]);
    expect(daysInMonth(2024, 2)).toBe(29);
    expect(daysInMonth(2023, 2)).toBe(28);
    expect([1, 3, 4, 12].map((m) => daysInMonth(2023, m))).toEqual([31, 31, 30, 31]);
    expect(() => daysInMonth(2024, 0)).toThrow(RangeError);
    expect(() => daysInMonth(2024, 13)).toThrow(RangeError);
    expect(() => daysInMonth(2024.5, 1)).toThrow(RangeError);
  });

  it('parseDateOnly is strict', () => {
    expect(parseDateOnly('2024-02-29')).toEqual({ y: 2024, m: 2, d: 29 });
    for (const bad of ['2023-02-29', '2024-00-10', '2024-04-31', '24-01-01', '2024-01-01T00:00', ' 2024-01-01', '0000-06-01']) {
      expect(parseDateOnly(bad), bad).toBeNull();
    }
    expect(parseDateOnly(20240101 as unknown as string)).toBeNull();
  });

  it('day numbers: 1970-01-01 is 0 and 2000-03-01 is 11017', () => {
    expect(toDayNumber('1970-01-01')).toBe(0);
    expect(toDayNumber('1969-12-31')).toBe(-1);
    expect(toDayNumber('2000-03-01')).toBe(11017);
    expect(fromDayNumber(0)).toBe('1970-01-01');
    expect(fromDayNumber(11017)).toBe('2000-03-01');
    expect(fromDayNumber(toDayNumber('0001-01-01'))).toBe('0001-01-01');
    expect(fromDayNumber(toDayNumber('9999-12-31'))).toBe('9999-12-31');
  });

  it('day numbers reject the invalid and the out of range', () => {
    expect(() => toDayNumber('2023-02-30')).toThrow(RangeError);
    expect(() => fromDayNumber(1.5)).toThrow(RangeError);
    expect(() => fromDayNumber(NaN)).toThrow(RangeError);
    expect(() => fromDayNumber(toDayNumber('9999-12-31') + 1)).toThrow(RangeError);
    expect(() => fromDayNumber(toDayNumber('0001-01-01') - 1)).toThrow(RangeError);
  });

  it('addDays handles negatives, zero and non-integers', () => {
    expect(addDays('2024-03-01', -1)).toBe('2024-02-29');
    expect(addDays('2024-03-01', 0)).toBe('2024-03-01');
    expect(() => addDays('2024-03-01', 0.5)).toThrow(RangeError);
    expect(() => addDays('2024-03-01', Infinity)).toThrow(RangeError);
    expect(() => addDays('2024-03-01', 1e12)).toThrow(RangeError);
  });

  it('addMonths clamps to the target month and handles negatives and the year range', () => {
    expect(addMonths('2024-03-31', -1)).toBe('2024-02-29');
    expect(addMonths('2024-01-15', -13)).toBe('2022-12-15');
    expect(addMonths('2024-05-31', 1)).toBe('2024-06-30');
    expect(() => addMonths('9999-12-01', 1)).toThrow(RangeError);
    expect(() => addMonths('0001-01-01', -1)).toThrow(RangeError);
    expect(() => addMonths('2024-01-01', 1.5)).toThrow(RangeError);
  });

  it('addYears and addTerm', () => {
    expect(addYears('2024-02-29', -4)).toBe('2020-02-29');
    expect(addTerm('2024-01-31', { value: 1, unit: 'months' })).toBe('2024-02-29');
    expect(addTerm('2024-01-31', { value: 10, unit: 'days' })).toBe('2024-02-10');
    expect(() => addTerm('2024-01-31', { value: 1, unit: 'weeks' as never })).toThrow(RangeError);
  });

  it('daysBetween is signed', () => {
    expect(daysBetween('2024-01-01', '2024-03-01')).toBe(60);
    expect(daysBetween('2024-03-01', '2024-01-01')).toBe(-60);
    expect(daysBetween('2023-01-01', '2024-01-01')).toBe(365);
    expect(daysBetween('2024-01-01', '2025-01-01')).toBe(366);
  });

  it('reminderDate defaults to 3 days before and accepts other leads', () => {
    expect(reminderDate('2024-03-01')).toBe('2024-02-27');
    expect(reminderDate('2024-03-01', 0)).toBe('2024-03-01');
    expect(reminderDate('2024-01-02', 7)).toBe('2023-12-26');
    expect(() => reminderDate('2024-03-01', -1)).toThrow(RangeError);
    expect(() => reminderDate('2024-03-01', 1.5)).toThrow(RangeError);
  });
});
