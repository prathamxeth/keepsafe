// Stage 1 of Ask My Drawer: read a plain-English question into a structured filter.
// Pure and deterministic: no LLM, no clock (`today` is passed in), no database. Nothing in a
// question is trusted. It only selects among fixed intents, dates, amounts and search words.
import { addMonths, daysInMonth, parseDateOnly, type DateOnly } from '../deadlines';
import { CURRENCY_EXPONENTS, parseMoney } from '../extraction/money';

export type Intent = 'warranty_expiry' | 'return_deadline' | 'total_spent' | 'price_hike' | 'find';

export interface DateRange {
  from: DateOnly;
  to: DateOnly; // inclusive
}

/**
 * An amount in the question, parsed at every exponent a receipt can have (0, 2 and 3), because
 * the receipts being searched have different currencies. The query picks one per row with
 * CASE minor_unit_exponent. An exponent at which the text is not a valid amount is null.
 */
export interface AmountBound {
  raw: string;
  inclusive: boolean;
  e0: number | null;
  e2: number | null;
  e3: number | null;
}

export interface Keyword {
  /** Lowercase word from the question. */
  word: string;
  /** The word and its singular form, if different ("headphones", "headphone"). */
  variants: string[];
}

export interface ParsedFilter {
  intent: Intent;
  dateRange: DateRange | null;
  amount: { min: AmountBound | null; max: AmountBound | null };
  keywords: Keyword[];
}

export const MAX_KEYWORDS = 5;
export const MAX_QUESTION_LENGTH = 500;

const MONTHS: Readonly<Record<string, number>> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8,
  september: 9, october: 10, november: 11, december: 12,
  jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};
const MONTH_ALT = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join('|');

const pad = (n: number, w: number): string => String(n).padStart(w, '0');

function monthRange(y: number, m: number): DateRange | null {
  if (y < 1 || y > 9999) return null;
  const from = `${pad(y, 4)}-${pad(m, 2)}-01`;
  return { from, to: `${pad(y, 4)}-${pad(m, 2)}-${pad(daysInMonth(y, m), 2)}` };
}

function yearRange(y: number): DateRange | null {
  return y < 1 || y > 9999 ? null : { from: `${pad(y, 4)}-01-01`, to: `${pad(y, 4)}-12-31` };
}

// ---------------------------------------------------------------------------
// Intent
// ---------------------------------------------------------------------------
const INTENT_RULES: readonly [Intent, RegExp][] = [
  ['warranty_expiry', /\b(?:warrant(?:y|ies)|guarantee[sd]?|expir(?:e|es|ed|ing|y))\b/],
  ['return_deadline', /\b(?:returns?|returned|returning|refunds?|refunded)\b/],
  // An explicit increase phrase wins over a generic "how much" in questions such as
  // "How much did my price go up?".
  ['price_hike', /\b(?:price (?:increase|hike|rise|jump)s?|prices? (?:went|gone|go|going) up|went up|gone up|raised (?:the )?price|price went up)\b/],
  ['total_spent', /\b(?:total|spent|spend|spending|how much)\b/],
];

function detectIntent(lower: string): Intent {
  for (const [intent, re] of INTENT_RULES) if (re.test(lower)) return intent;
  return 'find';
}

// ---------------------------------------------------------------------------
// Date range
// ---------------------------------------------------------------------------
interface Consumed {
  range: DateRange | null;
  /** The question with the date phrase removed. */
  rest: string;
}

function readDateRange(lower: string, today: DateOnly): Consumed {
  const t = parseDateOnly(today);
  if (t === null) throw new RangeError(`invalid today: ${JSON.stringify(today)}`);

  // Two ISO dates, or one.
  const isoDates = Array.from(lower.matchAll(/\b(\d{4}-\d{2}-\d{2})\b/g)).map((m) => m[1]);
  const valid = isoDates.filter((d) => parseDateOnly(d) !== null);
  if (valid.length >= 2) {
    const [a, b] = [valid[0], valid[1]].sort();
    return { range: { from: a, to: b }, rest: lower.replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ') };
  }
  if (valid.length === 1) {
    return { range: { from: valid[0], to: valid[0] }, rest: lower.replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ') };
  }

  // A named month and a year: "in March 2024", "March of 2024", "mar 2024".
  const named = new RegExp(`\\b(${MONTH_ALT})\\.?(?:\\s+of)?\\s+(\\d{4})\\b`).exec(lower);
  if (named) {
    const range = monthRange(Number(named[2]), MONTHS[named[1]]);
    if (range) return { range, rest: lower.replace(named[0], ' ') };
  }

  const relative: readonly [RegExp, () => DateRange | null][] = [
    [/\bthis month\b/, () => monthRange(t.y, t.m)],
    [/\blast month\b/, () => {
      const first = addMonthsSafe(`${pad(t.y, 4)}-${pad(t.m, 2)}-01`, -1);
      return first === null ? null : monthRange(Number(first.slice(0, 4)), Number(first.slice(5, 7)));
    }],
    [/\bthis year\b/, () => yearRange(t.y)],
    [/\blast year\b/, () => yearRange(t.y - 1)],
  ];
  for (const [re, make] of relative) {
    const m = re.exec(lower);
    if (m) {
      const range = make();
      if (range) return { range, rest: lower.replace(m[0], ' ') };
    }
  }

  // A bare year: "in 2023".
  const year = /\b(?:in|during|for|of)\s+((?:19|20)\d{2})\b/.exec(lower);
  if (year) {
    const range = yearRange(Number(year[1]));
    if (range) return { range, rest: lower.replace(year[0], ' ') };
  }
  return { range: null, rest: lower };
}

function addMonthsSafe(date: DateOnly, n: number): DateOnly | null {
  try {
    return addMonths(date, n);
  } catch (e) {
    if (e instanceof RangeError) return null;
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Amount bounds
// ---------------------------------------------------------------------------
const QUESTION_CODES = Object.keys(CURRENCY_EXPONENTS).map((code) => code.toLowerCase()).join('|');
const MONEY = `(?:[$€£₹¥]\\s?|(?:${QUESTION_CODES})\\s)?\\d[\\d.,]*(?:\\s?(?:${QUESTION_CODES})\\b)?`;
const AMOUNT_RULES: readonly { re: RegExp; side: 'min' | 'max'; inclusive: boolean }[] = [
  { re: new RegExp(`\\b(?:at least|no less than|not less than|minimum of)\\s+(${MONEY})`, 'g'), side: 'min', inclusive: true },
  { re: new RegExp(`\\b(?:at most|no more than|not more than|maximum of)\\s+(${MONEY})`, 'g'), side: 'max', inclusive: true },
  { re: new RegExp(`\\b(?:over|above|more than|greater than|exceeding)\\s+(${MONEY})`, 'g'), side: 'min', inclusive: false },
  { re: new RegExp(`\\b(?:under|below|less than|cheaper than|lower than)\\s+(${MONEY})`, 'g'), side: 'max', inclusive: false },
];

function bound(raw: string, inclusive: boolean): AmountBound | null {
  const e0 = parseMoney(raw, 0);
  const e2 = parseMoney(raw, 2);
  const e3 = parseMoney(raw, 3);
  // An amount that no receipt exponent can read is not a bound.
  return e0 === null && e2 === null && e3 === null ? null : { raw: raw.trim(), inclusive, e0, e2, e3 };
}

function readAmounts(text: string): { min: AmountBound | null; max: AmountBound | null; rest: string } {
  const out: { min: AmountBound | null; max: AmountBound | null } = { min: null, max: null };
  let rest = text;
  for (const { re, side, inclusive } of AMOUNT_RULES) {
    for (const m of Array.from(text.matchAll(re))) {
      // A number that is really a date part ("over 2024") is not an amount, but there is no way to
      // know, so the first bound of each side wins and the rest of the sentence is untouched.
      const b = bound(m[1].replace(/\s+/g, ' '), inclusive);
      if (b !== null && out[side] === null) {
        out[side] = b;
        rest = rest.replace(m[0], ' ');
      }
    }
  }
  return { ...out, rest };
}

// ---------------------------------------------------------------------------
// Keywords
// ---------------------------------------------------------------------------
const STOP_WORDS: ReadonlySet<string> = new Set(
  (
    'a an and any are as at be been being but by can could did do does doing done for from get give had has have how i if ' +
    'in into is it its me my of on or our show so tell that the their them then there these this those to up us was we ' +
    'were what when where which who whom why will with would you your ' +
    'all find list look looking search found see want need please also about around ' +
    'much many most some more less than over under above below at least most exactly between before after during since until ' +
    'buy buys bought buying purchase purchases purchased paid pay spent spend spending total totals sum cost costs ' +
    'warranty warranties warrantee guarantee guarantees guaranteed expire expires expired expiring expiry expiration ' +
    'return returns returned returning refund refunds refunded deadline deadlines window windows ' +
    'price prices increase increases increased hike hikes rise rises went gone go going raised subscription ' +
    'receipt receipts bill bills invoice invoices order orders item items thing things ' +
    'month months year years day days week weeks last this next ago today now ' +
    'store shop s'
  ).split(' '),
);

/** Singular form of a plural-looking word, or null. */
export function singular(word: string): string | null {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && /(?:ses|xes|zes|ches|shes)$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss') && !word.endsWith('us') && !word.endsWith('is')) return word.slice(0, -1);
  return null;
}

/** True when a token is generic query language rather than a merchant/item search term. */
export function isStopWord(word: string): boolean {
  const normalized = word.toLowerCase();
  return normalized.length < 2 || normalized.length > 40 || STOP_WORDS.has(normalized);
}

function readKeywords(text: string): Keyword[] {
  const seen = new Set<string>();
  const out: Keyword[] = [];
  const words = text
    .normalize('NFKC')
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u);
  for (const w of words) {
    if (isStopWord(w) || seen.has(w)) continue;
    seen.add(w);
    const s = singular(w);
    out.push({ word: w, variants: s === null ? [w] : [w, s] });
    if (out.length === MAX_KEYWORDS) break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Public
// ---------------------------------------------------------------------------
/** `today` is a 'YYYY-MM-DD' date (UTC). Throws RangeError when it is not a real date. */
export function parseQuestion(question: string, today: DateOnly): ParsedFilter {
  const lower = question.normalize('NFKC').toLowerCase().slice(0, MAX_QUESTION_LENGTH * 2);
  const intent = detectIntent(lower);
  const { range, rest } = readDateRange(lower, today);
  const { min, max, rest: withoutAmounts } = readAmounts(rest);
  return { intent, dateRange: range, amount: { min, max }, keywords: readKeywords(withoutAmounts) };
}

/** True when the filter has nothing to search by. A `find` with no constraint finds nothing. */
export function isUnconstrained(f: ParsedFilter): boolean {
  return f.intent === 'find' && f.keywords.length === 0 && f.dateRange === null && f.amount.min === null && f.amount.max === null;
}
