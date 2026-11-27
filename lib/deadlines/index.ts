// Deadline arithmetic. Pure: no imports, no clock, no `Date`.
//
// Every date is a 'YYYY-MM-DD' string and every difference is an integer day count, so
// there is no timezone drift. Day numbers use the civil-from-days algorithm (integer
// division and modulo only).
//
// Rules (design: Deadline Calculation Module):
//  - a deadline is computed once from the purchase date, never chained, so a month-end
//    clamp is applied once ("Jan 31 + 2 months" is not "Jan 31 + 1 month + 1 month");
//  - the return deadline is the last day a return is allowed (inclusive);
//  - `standard` and `unprinted` terms use the defaults and are flagged `is_estimated`;
//  - `none` gives no deadline, and a missing purchase date gives no deadlines;
//  - input outside the supported range throws RangeError.

export type DateOnly = string; // 'YYYY-MM-DD', years 0001-9999
export type TermUnit = 'days' | 'months' | 'years';
export interface Term {
  value: number; // integer >= 1
  unit: TermUnit;
}
export type TermSource = 'printed' | 'standard' | 'unprinted' | 'none';
export interface TermSpec {
  source: TermSource;
  term?: Term; // required when source = 'printed'
}
export interface Deadline {
  date: DateOnly;
  days: number; // daysBetween(purchase, date); addDays(purchase, days) reproduces date
  is_estimated: boolean;
}
export interface Deadlines {
  return: Deadline | null;
  warranty: Deadline | null;
}

export const DEFAULT_RETURN_DAYS = 30;
export const DEFAULT_WARRANTY_DAYS = 365;
export const DEFAULT_REMINDER_LEAD_DAYS = 3;

/** Largest printed term the module accepts. The parsers apply the same limits first. */
export const MAX_TERM_DAYS = 36500;
export const MAX_TERM_MONTHS = 1200;
export const MAX_TERM_YEARS = 100;

const MIN_YEAR = 1;
const MAX_YEAR = 9999;

export function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** Days in a month. `month` is 1-12. */
export function daysInMonth(year: number, month: number): number {
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    throw new RangeError(`daysInMonth: invalid year/month ${year}/${month}`);
  }
  return month === 2 && isLeapYear(year) ? 29 : MONTH_DAYS[month - 1];
}

/** Strict parse of a real calendar date between 0001-01-01 and 9999-12-31, else null. */
export function parseDateOnly(s: string): { y: number; m: number; d: number } | null {
  if (typeof s !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (y < MIN_YEAR || y > MAX_YEAR || m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return null;
  return { y, m, d };
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, '0');
}

function format(y: number, m: number, d: number): DateOnly {
  return `${pad(y, 4)}-${pad(m, 2)}-${pad(d, 2)}`;
}

function mustParse(s: string, what = 'date'): { y: number; m: number; d: number } {
  const p = parseDateOnly(s);
  if (p === null) throw new RangeError(`invalid ${what}: ${JSON.stringify(s)}`);
  return p;
}

function mustBeInteger(n: number, what: string): void {
  if (!Number.isSafeInteger(n)) throw new RangeError(`${what} must be a safe integer, got ${n}`);
}

/** Days since 1970-01-01 of a proleptic Gregorian date (Hinnant's days_from_civil). */
function daysFromCivil(y0: number, m: number, d: number): number {
  const y = m <= 2 ? y0 - 1 : y0;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400; // [0, 399]
  const doy = Math.floor((153 * (m > 2 ? m - 3 : m + 9) + 2) / 5) + d - 1; // [0, 365]
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy; // [0, 146096]
  return era * 146097 + doe - 719468;
}

/** Inverse of daysFromCivil (Hinnant's civil_from_days). */
function civilFromDays(z0: number): { y: number; m: number; d: number } {
  const z = z0 + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097; // [0, 146096]
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return { y: yoe + era * 400 + (m <= 2 ? 1 : 0), m, d };
}

const MIN_DAY_NUMBER = daysFromCivil(MIN_YEAR, 1, 1);
const MAX_DAY_NUMBER = daysFromCivil(MAX_YEAR, 12, 31);

/** Days since 1970-01-01. Throws RangeError for an invalid date. */
export function toDayNumber(s: DateOnly): number {
  const { y, m, d } = mustParse(s);
  return daysFromCivil(y, m, d);
}

/** Date for a day number. Throws RangeError outside 0001-01-01 to 9999-12-31. */
export function fromDayNumber(n: number): DateOnly {
  mustBeInteger(n, 'day number');
  if (n < MIN_DAY_NUMBER || n > MAX_DAY_NUMBER) throw new RangeError(`day number out of range: ${n}`);
  const { y, m, d } = civilFromDays(n);
  return format(y, m, d);
}

export function addDays(s: DateOnly, n: number): DateOnly {
  mustBeInteger(n, 'days');
  return fromDayNumber(toDayNumber(s) + n);
}

/**
 * Adds calendar months and clamps the day to the target month, once:
 * 2024-01-31 + 1 month = 2024-02-29, 2023-12-31 + 1 month = 2024-01-31.
 */
export function addMonths(s: DateOnly, n: number): DateOnly {
  mustBeInteger(n, 'months');
  const { y, m, d } = mustParse(s);
  const k = y * 12 + (m - 1) + n;
  const year = Math.floor(k / 12);
  const month = k - year * 12 + 1;
  if (year < MIN_YEAR || year > MAX_YEAR) throw new RangeError(`result year out of range: ${year}`);
  return format(year, month, Math.min(d, daysInMonth(year, month)));
}

/** `n` years is 12 * n months: 2024-02-29 + 1 year = 2025-02-28. */
export function addYears(s: DateOnly, n: number): DateOnly {
  mustBeInteger(n, 'years');
  return addMonths(s, 12 * n);
}

/** Throws RangeError for a term that is not an integer >= 1 or exceeds the supported maximum. */
export function assertTermInBounds(t: Term): void {
  mustBeInteger(t.value, 'term value');
  if (t.value < 1) throw new RangeError(`term value must be at least 1, got ${t.value}`);
  const max = t.unit === 'days' ? MAX_TERM_DAYS : t.unit === 'months' ? MAX_TERM_MONTHS : t.unit === 'years' ? MAX_TERM_YEARS : 0;
  if (max === 0) throw new RangeError(`unknown term unit: ${String(t.unit)}`);
  if (t.value > max) throw new RangeError(`term of ${t.value} ${t.unit} is above the maximum of ${max}`);
}

export function addTerm(s: DateOnly, t: Term): DateOnly {
  assertTermInBounds(t);
  if (t.unit === 'days') return addDays(s, t.value);
  if (t.unit === 'months') return addMonths(s, t.value);
  return addYears(s, t.value);
}

/** Signed difference in days: to - from. */
export function daysBetween(from: DateOnly, to: DateOnly): number {
  return toDayNumber(to) - toDayNumber(from);
}

function deadlineFor(purchase: DateOnly, spec: TermSpec, defaultDays: number): Deadline | null {
  switch (spec.source) {
    case 'none':
      return null;
    case 'printed': {
      if (spec.term === undefined) throw new RangeError('a printed term needs a term');
      const date = addTerm(purchase, spec.term);
      return { date, days: daysBetween(purchase, date), is_estimated: false };
    }
    case 'standard':
    case 'unprinted':
      return { date: addDays(purchase, defaultDays), days: defaultDays, is_estimated: true };
    default:
      throw new RangeError(`unknown term source: ${String((spec as { source: unknown }).source)}`);
  }
}

/**
 * Return and warranty deadlines from the purchase date. A null purchase date gives no
 * deadlines: a purchase date is never estimated.
 */
export function computeDeadlines(purchase: DateOnly | null, ret: TermSpec, warranty: TermSpec): Deadlines {
  if (purchase === null) return { return: null, warranty: null };
  mustParse(purchase, 'purchase date');
  return {
    return: deadlineFor(purchase, ret, DEFAULT_RETURN_DAYS),
    warranty: deadlineFor(purchase, warranty, DEFAULT_WARRANTY_DAYS),
  };
}

/** The date a reminder fires: `leadDays` before the deadline (default 3). */
export function reminderDate(deadline: DateOnly, leadDays: number = DEFAULT_REMINDER_LEAD_DAYS): DateOnly {
  mustBeInteger(leadDays, 'lead days');
  if (leadDays < 0) throw new RangeError(`lead days must not be negative, got ${leadDays}`);
  return addDays(deadline, -leadDays);
}
