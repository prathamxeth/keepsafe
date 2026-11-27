// Helpers shared by the template parsers. Pure and deterministic.
import { CURRENCY_EXPONENTS } from '../money';
import { isRealCalendarDate } from '../schema';

export function splitLines(text: string): string[] {
  return text.split('\n').map((l) => l.trim());
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------
const MONTHS: Readonly<Record<string, number>> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5,
  jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9,
  oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};
const MONTH = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';

export interface ParsedDate {
  iso: string;
  /** The exact substring of the input the date was read from. */
  source: string;
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, '0');
}

function toIso(y: number, m: number, d: number): string | null {
  const iso = `${pad(y, 4)}-${pad(m, 2)}-${pad(d, 2)}`;
  return isRealCalendarDate(iso) ? iso : null;
}

interface Candidate {
  index: number;
  source: string;
  iso: string | null; // null = matched a date shape that is not a real or unambiguous date
}

const DATE_PATTERNS: ReadonlyArray<{ re: RegExp; read: (m: RegExpExecArray) => string | null }> = [
  // 2024-03-14, 2024/03/14, 2024.03.14 (year first is unambiguous)
  { re: /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/, read: (m) => toIso(+m[1], +m[2], +m[3]) },
  // 14 March 2024, 14th Mar. 2024
  {
    re: new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH})\\.?,?\\s+(\\d{4})\\b`, 'i'),
    read: (m) => toIso(+m[3], MONTHS[m[2].toLowerCase()], +m[1]),
  },
  // March 14, 2024
  {
    re: new RegExp(`\\b(${MONTH})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'i'),
    read: (m) => toIso(+m[3], MONTHS[m[1].toLowerCase()], +m[2]),
  },
  // 03/14/2024 or 14/03/2024. Read only when exactly one order is possible.
  {
    re: /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/,
    read: (m) => {
      const a = +m[1];
      const b = +m[2];
      if (a === b) return toIso(+m[3], a, b);
      if (a > 12 && b <= 12) return toIso(+m[3], b, a); // day first
      if (b > 12 && a <= 12) return toIso(+m[3], a, b); // month first
      return null; // 03/04/2024 could be either, so it is not read
    },
  },
];

/**
 * Finds the first date in `s` (leftmost wins). Never guesses: an ambiguous
 * day/month order or an impossible date such as 2023-02-30 yields null, and
 * a later date in the same string is not used instead.
 */
export function parseDate(s: string): ParsedDate | null {
  let best: Candidate | null = null;
  for (const { re, read } of DATE_PATTERNS) {
    const m = re.exec(s);
    if (m && (best === null || m.index < best.index)) {
      best = { index: m.index, source: m[0], iso: read(m) };
    }
  }
  return best !== null && best.iso !== null ? { iso: best.iso, source: best.source } : null;
}

// ---------------------------------------------------------------------------
// Amounts
// ---------------------------------------------------------------------------
const CODES = Object.keys(CURRENCY_EXPONENTS).join('|');
const SYM = '[$€£₹¥￥]';
/**
 * Shape of one printed amount: optional sign, parentheses, ISO code or symbol,
 * digits with separators, and a trailing CR, minus, or ISO code. Whether the digits
 * make sense is decided by parseMoney, not here.
 */
const AMOUNT =
  `(?:[-\\u2212]\\s*)?\\(?\\s*(?:(?:${CODES})\\s*)?(?:[-\\u2212]\\s*)?(?:${SYM}\\s*)?\\d[\\d.,]*` +
  `\\s*(?:[Cc][Rr]\\b|[-\\u2212])?\\s*\\)?(?:\\s*(?:${CODES}|${SYM}))?`;

const WHOLE_AMOUNT_RE = new RegExp(`^${AMOUNT}$`);
const TRAILING_AMOUNT_RE = new RegExp(`(?:^|[\\s:])(${AMOUNT})$`);
const PERCENT_RE = /(?:@\s*)?\(?\s*\d+(?:[.,]\d+)?\s*%\s*\)?/g;

/** True when the whole string has the shape of one amount. */
export function isAmountShaped(s: string): boolean {
  return WHOLE_AMOUNT_RE.test(s.trim());
}

/** Splits a line into a description and a trailing amount token, or null. */
export function splitTrailingAmount(line: string): { description: string; amount: string } | null {
  const m = TRAILING_AMOUNT_RE.exec(line);
  if (!m) return null;
  const amount = m[1].trim();
  const description = line.slice(0, m.index + m[0].length - m[1].length).trim();
  return description === '' ? null : { description, amount };
}

/**
 * True when a trailing amount token carries a decimal or grouping separator, a currency
 * symbol, or an ISO code. A bare integer ("54" in "Studio 54", "2" in "Shop 2") does not,
 * so it is not enough to call the line an item or to reject it as a merchant heading.
 */
export function hasAmountMarker(amount: string): boolean {
  return /[.,$€£₹¥￥]/.test(amount) || new RegExp(`(?:^|[^A-Za-z])(?:${CODES})(?![A-Za-z])`).test(amount);
}

/** Removes percentage text such as "(8.25%)" from the part of a line that follows a label. */
export function stripPercent(s: string): string {
  return s.replace(PERCENT_RE, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Text that follows a label, with separators removed: spaces, dots (leaders), colons, equals
 * signs, and a dash that stands alone ("Total - $5.00"). A dash attached to the amount is a
 * minus sign and stays ("Total: -$5.00").
 */
export function afterLabel(rest: string): string {
  let s = rest;
  for (;;) {
    const next = s.replace(/^[\s.:=]+/, '').replace(/^[-\u2013]+\s+/, '');
    if (next === s) return s.trim();
    s = next;
  }
}

/** How many of the given patterns match the text. Used by templates to decide whether they apply. */
export function countSignals(text: string, signals: readonly RegExp[]): number {
  return signals.reduce((n, re) => n + (re.test(text) ? 1 : 0), 0);
}
