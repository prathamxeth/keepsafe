// Keys that decide whether two receipts belong to the same recurring series.
// Pure and deterministic: the same text always gives the same key.

const LEGAL_SUFFIXES: ReadonlySet<string> = new Set(['inc', 'llc', 'ltd', 'corp', 'co', 'gmbh']);

const MONTH_TOKENS: ReadonlySet<string> = new Set([
  'jan', 'january', 'feb', 'february', 'mar', 'march', 'apr', 'april', 'may', 'jun', 'june',
  'jul', 'july', 'aug', 'august', 'sep', 'sept', 'september', 'oct', 'october', 'nov', 'november',
  'dec', 'december',
]);

/** NFKC, lowercase, diacritics stripped, every non-alphanumeric run reduced to one space. */
function tokens(text: string): string[] {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter((t) => t !== '');
}

/**
 * Merchant key: "Netflix, Inc." and "NETFLIX INC" both give "netflix". Trailing legal-suffix
 * tokens are dropped, but never the last remaining token ("Inc" alone stays "inc").
 * Returns '' when the text has no letters or digits.
 */
export function merchantKey(merchant: string): string {
  const t = tokens(merchant);
  while (t.length > 1 && LEGAL_SUFFIXES.has(t[t.length - 1])) t.pop();
  return t.join(' ');
}

export interface KeyedItem {
  description: string;
  amount_minor: number;
}

/**
 * Item key: the description of the line item with the largest amount (ties go to the first),
 * normalized like a merchant, with digit-only tokens and month names removed so that
 * "Premium - Jan 2024" and "Premium - Feb 2024" both give "premium". A receipt with no line
 * items gets '' (a merchant-only series).
 */
export function itemKey(items: readonly KeyedItem[]): string {
  let best: KeyedItem | null = null;
  for (const item of items) {
    if (best === null || item.amount_minor > best.amount_minor) best = item;
  }
  if (best === null) return '';
  const t = tokens(best.description);
  while (t.length > 1 && LEGAL_SUFFIXES.has(t[t.length - 1])) t.pop();
  return t.filter((tok) => !/^\p{N}+$/u.test(tok) && !MONTH_TOKENS.has(tok)).join(' ');
}

/**
 * `merchantKey + '|' + itemKey`. Null when the merchant is null or has no letters or digits,
 * so a receipt with an unreadable merchant never joins a series.
 */
export function seriesKey(merchant: string | null, items: readonly KeyedItem[]): string | null {
  if (merchant === null) return null;
  const mk = merchantKey(merchant);
  return mk === '' ? null : `${mk}|${itemKey(items)}`;
}
