// Money handling. Every amount is an integer in minor units. This module uses
// no floating-point arithmetic and no parseFloat. Digit strings are only turned
// into numbers once they are digit-only and checked with Number.isSafeInteger.

import type { ReviewReason } from './types';

// ---------------------------------------------------------------------------
// Static ISO 4217 exponent table. The exponent never comes from the text being
// parsed.
// ---------------------------------------------------------------------------

const EXPONENT_0 = [
  'BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'UYI', 'VND', 'VUV',
  'XAF', 'XOF', 'XPF',
];
const EXPONENT_3 = ['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND'];
const EXPONENT_4 = ['CLF', 'UYW'];
const EXPONENT_2 = [
  'AED', 'AFN', 'ALL', 'AMD', 'ANG', 'AOA', 'ARS', 'AUD', 'AWG', 'AZN', 'BAM', 'BBD', 'BDT', 'BGN',
  'BMD', 'BND', 'BOB', 'BRL', 'BSD', 'BTN', 'BWP', 'BYN', 'BZD', 'CAD', 'CDF', 'CHF', 'CNY', 'COP',
  'CRC', 'CUP', 'CVE', 'CZK', 'DKK', 'DOP', 'DZD', 'EGP', 'ERN', 'ETB', 'EUR', 'FJD', 'FKP', 'GBP',
  'GEL', 'GHS', 'GIP', 'GMD', 'GTQ', 'GYD', 'HKD', 'HNL', 'HTG', 'HUF', 'IDR', 'ILS', 'INR', 'IRR',
  'JMD', 'KES', 'KGS', 'KHR', 'KPW', 'KYD', 'KZT', 'LAK', 'LBP', 'LKR', 'LRD', 'LSL', 'MAD', 'MDL',
  'MGA', 'MKD', 'MMK', 'MNT', 'MOP', 'MRU', 'MUR', 'MVR', 'MWK', 'MXN', 'MYR', 'MZN', 'NAD', 'NGN',
  'NIO', 'NOK', 'NPR', 'NZD', 'PAB', 'PEN', 'PGK', 'PHP', 'PKR', 'PLN', 'QAR', 'RON', 'RSD', 'RUB',
  'SAR', 'SBD', 'SCR', 'SDG', 'SEK', 'SGD', 'SHP', 'SLE', 'SOS', 'SRD', 'SSP', 'STN', 'SVC', 'SYP',
  'SZL', 'THB', 'TJS', 'TMT', 'TOP', 'TRY', 'TTD', 'TWD', 'TZS', 'UAH', 'USD', 'UYU', 'UZS', 'VES',
  'WST', 'XCD', 'YER', 'ZAR', 'ZMW', 'ZWG',
];

export const CURRENCY_EXPONENTS: Readonly<Record<string, number>> = Object.freeze(
  Object.fromEntries([
    ...EXPONENT_0.map((c) => [c, 0] as const),
    ...EXPONENT_2.map((c) => [c, 2] as const),
    ...EXPONENT_3.map((c) => [c, 3] as const),
    ...EXPONENT_4.map((c) => [c, 4] as const),
  ]),
);

/** Exponent for an ISO 4217 code, or null when the code is not in the table. */
export function exponentFor(currency: string): number | null {
  return Object.prototype.hasOwnProperty.call(CURRENCY_EXPONENTS, currency)
    ? CURRENCY_EXPONENTS[currency]
    : null;
}

const CODE_ALT = Object.keys(CURRENCY_EXPONENTS).join('|');
const SYMBOLS = '$€£₹¥￥';

// ---------------------------------------------------------------------------
// parseMoney
// ---------------------------------------------------------------------------

const STRIP_CODES_RE = new RegExp(`(^|[^A-Za-z])(?:${CODE_ALT})(?![A-Za-z])`, 'gi');
const STRIP_SYMBOLS_RE = new RegExp(`[${SYMBOLS}]`, 'g');

/** Build the minor-unit integer from digit-only strings. Null when not a safe integer. */
function toMinor(whole: string, fraction: string, exponent: number): number | null {
  const digits = (whole + fraction.padEnd(exponent, '0')).replace(/^0+(?=\d)/, '');
  if (digits.length === 0 || digits.length > 16) return null;
  const value = parseInt(digits, 10);
  return Number.isSafeInteger(value) ? value : null;
}

/**
 * Check digit groups that were separated by a grouping mark. The first group has
 * 1 to 3 digits and no leading zero. The last group has 3 digits. Middle groups
 * are all 3 digits, or all 2 digits when Indian grouping (1,23,456) is allowed.
 */
function groupsOk(groups: string[], allowIndian: boolean): boolean {
  if (groups.some((g) => !/^\d+$/.test(g))) return false;
  if (groups.length === 1) return true;
  const first = groups[0];
  if (first.length > 3 || first.startsWith('0')) return false;
  if (groups[groups.length - 1].length !== 3) return false;
  const middle = groups.slice(1, -1);
  if (middle.every((g) => g.length === 3)) return true;
  return allowIndian && middle.every((g) => g.length === 2);
}

/**
 * Parse a printed amount into integer minor units, or null when it cannot be
 * read without guessing. `exponent` comes from the ISO 4217 table.
 */
export function parseMoney(raw: string, exponent: number): number | null {
  if (!Number.isInteger(exponent) || exponent < 0 || exponent > 4) {
    throw new RangeError(`parseMoney: exponent must be an integer from 0 to 4, got ${exponent}`);
  }
  if (typeof raw !== 'string') return null;

  // 1. Strip currency codes and symbols, then whitespace.
  let s = raw.replace(STRIP_CODES_RE, '$1').replace(STRIP_SYMBOLS_RE, '').trim();
  // A space between digit groups is a grouping mark only when 3 digits follow it.
  s = s.replace(/(\d)\s+(?=\d{3}(?!\d))/g, '$1');
  if (/\d\s+\d/.test(s)) return null;
  s = s.replace(/\s+/g, '');

  // Sign: parentheses, a leading '-', a trailing '-' or 'CR'. Two signs are ambiguous.
  let signs = 0;
  if (s.startsWith('(') && s.endsWith(')')) {
    signs++;
    s = s.slice(1, -1);
  }
  if (s.startsWith('-') || s.startsWith('\u2212')) {
    signs++;
    s = s.slice(1);
  }
  if (/cr$/i.test(s)) {
    signs++;
    s = s.slice(0, -2);
  } else if (s.endsWith('-') || s.endsWith('\u2212')) {
    signs++;
    s = s.slice(0, -1);
  }
  if (signs > 1) return null;
  if (!/^[0-9.,]+$/.test(s) || !/\d/.test(s)) return null;

  const magnitude = parseUnsigned(s, exponent);
  if (magnitude === null) return null;
  return signs === 1 && magnitude !== 0 ? -magnitude : magnitude;
}

function parseUnsigned(s: string, exponent: number): number | null {
  const hasDot = s.includes('.');
  const hasComma = s.includes(',');

  // 2. Exponent 0: every separator is a grouping mark followed by exactly 3 digits.
  if (exponent === 0) {
    const groups = s.split(/[.,]/);
    return groupsOk(groups, false) ? toMinor(groups.join(''), '', 0) : null;
  }

  if (!hasDot && !hasComma) return toMinor(s, '', exponent);

  // 3a. Both separators: the last one is the decimal separator, the other is grouping.
  if (hasDot && hasComma) {
    const last = Math.max(s.lastIndexOf('.'), s.lastIndexOf(','));
    const decimal = s[last];
    const grouping = decimal === '.' ? ',' : '.';
    const whole = s.slice(0, last);
    const fraction = s.slice(last + 1);
    if (whole.includes(decimal)) return null; // decimal separator may appear once only
    if (fraction.length < 1 || fraction.length > exponent) return null;
    const groups = whole.split(grouping);
    return groupsOk(groups, true) ? toMinor(groups.join(''), fraction, exponent) : null;
  }

  const sep = hasDot ? '.' : ',';
  const parts = s.split(sep);

  // 3b. One separator type that repeats is grouping, with no fractional part.
  if (parts.length > 2) {
    return groupsOk(parts, true) ? toMinor(parts.join(''), '', exponent) : null;
  }

  // 3c. A single separator.
  const [before, after] = parts;
  if (after.length === 3) {
    // Grouping, except that exponent 3 (or more) makes it ambiguous.
    if (exponent >= 3) return null;
    return groupsOk(parts, true) ? toMinor(before + after, '', exponent) : null;
  }
  if (after.length >= 1 && after.length <= exponent) {
    return toMinor(before, after, exponent);
  }
  return null;
}

// ---------------------------------------------------------------------------
// formatMoney
// ---------------------------------------------------------------------------

const SYMBOL_FOR: Readonly<Record<string, string>> = { USD: '$', EUR: '€', GBP: '£', INR: '₹' };

/**
 * Format minor units for display, e.g. (123456, 'USD', 2) -> '$1,234.56'. The
 * whole part is grouped with ',' and the decimal mark is '.', so parseMoney reads
 * it back unchanged (apart from exponent 3 values below 1000 whole units, which
 * parseMoney treats as ambiguous). Pure string arithmetic, no division.
 */
export function formatMoney(minor: number, currency: string, exponent: number): string {
  if (!Number.isSafeInteger(minor)) {
    throw new RangeError(`formatMoney: minor must be a safe integer, got ${minor}`);
  }
  if (!Number.isInteger(exponent) || exponent < 0 || exponent > 4) {
    throw new RangeError(`formatMoney: exponent must be an integer from 0 to 4, got ${exponent}`);
  }
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new RangeError(`formatMoney: currency must be an ISO 4217 alpha-3 code, got ${currency}`);
  }
  const digits = String(Math.abs(minor)).padStart(exponent + 1, '0');
  const whole = digits.slice(0, digits.length - exponent);
  const fraction = exponent > 0 ? digits.slice(digits.length - exponent) : '';
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const prefix = SYMBOL_FOR[currency] ?? `${currency} `;
  const sign = minor < 0 ? '-' : '';
  return `${sign}${prefix}${grouped}${fraction ? `.${fraction}` : ''}`;
}

// ---------------------------------------------------------------------------
// Currency resolution
// ---------------------------------------------------------------------------

export interface CurrencyResolution {
  currency: string | null;
  minor_unit_exponent: number | null;
  review_reasons: ReviewReason[];
}

// An ISO code counts as explicit only next to an amount or after a "Currency:"
// label, so that an uppercase word such as "ALL" or "TOP" is not read as a code.
const EXPLICIT_BEFORE_AMOUNT = new RegExp(
  `(?:^|[^A-Za-z])(${CODE_ALT})(?![A-Za-z0-9-])(?=\\s*[-(]?\\s*[${SYMBOLS}]?\\s*\\d)`,
  'g',
);
const EXPLICIT_AFTER_AMOUNT = new RegExp(`\\d\\s{0,3}(${CODE_ALT})(?![A-Za-z0-9-])`, 'g');
const EXPLICIT_LABELLED = new RegExp(`currency(?: code)?\\s*[:=]?\\s*(${CODE_ALT})(?![A-Za-z])`, 'gi');

function unresolved(reason: ReviewReason): CurrencyResolution {
  return { currency: null, minor_unit_exponent: null, review_reasons: [reason] };
}

/**
 * Resolve the currency of a whole document.
 * - An explicit ISO code wins over any symbol ("$" with "CAD" resolves to CAD).
 * - Two different explicit codes are ambiguous.
 * - Without a code, "$" is USD, "€" EUR, "£" GBP, "₹" INR. "¥" is JPY or CNY, so it is
 *   `currency_ambiguous`, as is a document mixing different symbols.
 * - No default is applied: with no code or symbol the result is `missing_currency`.
 */
export function resolveCurrency(text: string): CurrencyResolution {
  const codes = new Set<string>();
  for (const re of [EXPLICIT_BEFORE_AMOUNT, EXPLICIT_AFTER_AMOUNT, EXPLICIT_LABELLED]) {
    for (const m of Array.from(text.matchAll(re))) codes.add(m[1].toUpperCase());
  }
  if (codes.size === 1) {
    const currency = Array.from(codes)[0];
    return { currency, minor_unit_exponent: exponentFor(currency), review_reasons: [] };
  }
  if (codes.size > 1) return unresolved('currency_ambiguous');

  const symbols = new Set<string>();
  let ambiguous = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '$') {
      const prev = text[i - 1];
      if (prev !== undefined && /[A-Za-z]/.test(prev)) {
        // "US$" is USD. Other prefixes (C$, A$, HK$, ...) name a different dollar.
        if (text.slice(Math.max(0, i - 2), i).toUpperCase() === 'US') symbols.add('USD');
        else ambiguous = true;
      } else {
        symbols.add('USD');
      }
    } else if (ch === '€') symbols.add('EUR');
    else if (ch === '£') symbols.add('GBP');
    else if (ch === '₹') symbols.add('INR');
    else if (ch === '¥' || ch === '￥') ambiguous = true;
  }
  if (ambiguous || symbols.size > 1) return unresolved('currency_ambiguous');
  if (symbols.size === 1) {
    const currency = Array.from(symbols)[0];
    return { currency, minor_unit_exponent: exponentFor(currency), review_reasons: [] };
  }
  return unresolved('missing_currency');
}

/**
 * Same digits as formatMoney, always prefixed with the ISO code: "USD 1,299.00", "JPY 1,848",
 * "-USD 5.00". Alert messages and Ask My Drawer citations use this form, so an amount is never
 * ambiguous between dollar currencies and parseMoney reads it back unchanged.
 */
export function formatMoneyCode(minor: number, currency: string, exponent: number): string {
  const f = formatMoney(minor, currency, exponent);
  const symbol = SYMBOL_FOR[currency];
  const sign = f.startsWith('-') ? '-' : '';
  const body = f.slice(sign.length);
  return `${sign}${currency} ${symbol !== undefined && body.startsWith(symbol) ? body.slice(symbol.length) : body.slice(`${currency} `.length)}`;
}
