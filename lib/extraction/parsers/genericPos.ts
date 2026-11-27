// genericPos: the general retail point-of-sale template and the fallback for every
// document no specialised template claims. A retail document that says nothing about
// returns or warranty is `unprinted`, so its deadlines are flagged estimates.
import type { ParsedReceipt, Term, TermSpec, TermUnit } from '../types';
import { ProvenanceTracker } from './provenance';
import { readCommonFields } from './reader';
import type { ParserContext, ReceiptTemplate } from './types';

// ---------------------------------------------------------------------------
// Return and warranty wording
// ---------------------------------------------------------------------------
const WORDS: Readonly<Record<string, number>> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12,
};
const NUM = `(\\d{1,6}|${Object.keys(WORDS).join('|')})`;
const UNIT = '(day|week|month|year)s?';
const GAP = (stop: string, max: number): string => `(?:(?!${stop})[^\\n.\\d]){0,${max}}?`;

interface TermPattern {
  re: RegExp;
  /** Capture group numbers of the count and the unit. */
  n: number;
  unit: number;
}
const RETURN_PRINTED: readonly TermPattern[] = [
  // "30-day return policy", "30 days to return"
  { re: new RegExp(`\\b${NUM}[\\s-]*${UNIT}\\b${GAP('warrant', 30)}\\b(?:return|refund|exchange)`, 'i'), n: 1, unit: 2 },
  // "Returns accepted within 30 days", "Return window: 30 days"
  { re: new RegExp(`\\b(?:returns?|refunds?|exchanges?)\\b${GAP('warrant', 50)}${NUM}[\\s-]*${UNIT}\\b`, 'i'), n: 1, unit: 2 },
];
const WARRANTY_PRINTED: readonly TermPattern[] = [
  // "1-year limited warranty", "12 month manufacturer warranty"
  { re: new RegExp(`\\b${NUM}[\\s-]*${UNIT}\\b${GAP('return|refund|exchange', 30)}\\bwarranty`, 'i'), n: 1, unit: 2 },
  // "Warranty: 2 years", "Warranty period 24 months"
  { re: new RegExp(`\\bwarranty\\b${GAP('return|refund|exchange', 40)}${NUM}[\\s-]*${UNIT}\\b`, 'i'), n: 1, unit: 2 },
];
const RETURN_NONE_RE =
  /\b(?:no\s+(?:returns?|refunds?|exchanges?)(?!\s+(?:after|beyond|past|later))|all\s+sales\s+(?:are\s+)?final|final\s+sale|non-?refundable|returns?\s+not\s+(?:accepted|permitted)|not\s+(?:returnable|refundable))\b/i;
const WARRANTY_NONE_RE =
  /\b(?:no\s+warranty|without\s+(?:a\s+)?warranty|(?:sold\s+)?as[\s-]is|warranty\s+(?:void|not\s+included|not\s+provided|disclaimed))\b/i;
const WARRANTY_LIFETIME_RE = /\blifetime\s+(?:limited\s+)?warranty\b/i;
const RETURN_STANDARD_RE =
  /\b(?:standard\s+(?:return|refund|exchange)|(?:return|refund)s?\s+(?:are\s+)?(?:subject\s+to|per|as\s+per|according\s+to)\s+(?:our\s+|the\s+)?(?:standard|usual|regular))/i;
const WARRANTY_STANDARD_RE =
  /\b(?:standard\s+(?:(?:manufacturer'?s?|limited)\s+)?warranty|warranty\b[^\n.\d]{0,30}\bstandard\b)/i;

/**
 * Largest printed term a parser accepts. A larger one is read as a misprint or noise, not
 * as a deadline. These mirror the limits in lib/deadlines (which this module does not import,
 * so the parsers stay independent of it). A test keeps the two sets equal.
 */
export const TERM_LIMITS: Readonly<Record<TermUnit, number>> = { days: 36500, months: 1200, years: 100 };

export function termInBounds(term: Term): boolean {
  return Number.isInteger(term.value) && term.value >= 1 && term.value <= TERM_LIMITS[term.unit];
}

function readTerm(text: string, patterns: readonly TermPattern[]): { term: Term; source: string } | null {
  let best: { index: number; term: Term; source: string } | null = null;
  for (const { re, n, unit } of patterns) {
    const m = re.exec(text);
    if (!m) continue;
    const raw = m[n].toLowerCase();
    const count = /^\d+$/.test(raw) ? parseInt(raw, 10) : WORDS[raw];
    if (!Number.isInteger(count) || count < 1) continue;
    const u = m[unit].toLowerCase();
    // The term type has no weeks, so a week count is stated in days.
    const term: Term =
      u === 'week' ? { value: count * 7, unit: 'days' } : { value: count, unit: `${u}s` as TermUnit };
    if (best === null || m.index < best.index) best = { index: m.index, term, source: m[0] };
  }
  return best === null ? null : { term: best.term, source: best.source };
}

/**
 * Order: printed term, then "none", then "standard", then unprinted. genericPos is a
 * retail template, so a document that says nothing is `unprinted` (the deadline is a
 * flagged estimate). Provenance records the wording whenever the document has some.
 */
function readTermSpec(
  text: string,
  field: 'return_term' | 'warranty_term',
  prov: ProvenanceTracker,
): TermSpec {
  const isReturn = field === 'return_term';
  const printed = readTerm(text, isReturn ? RETURN_PRINTED : WARRANTY_PRINTED);
  if (printed) {
    if (!termInBounds(printed.term)) {
      // A printed term above the limit gives no deadline. The default is not used either:
      // the document did state a term, so "nothing printed" would be wrong.
      prov.record(field, printed.source, 'term_out_of_range');
      return { source: 'none' };
    }
    if (prov.record(field, printed.source)) return { source: 'printed', term: printed.term };
  }
  const noneRe = isReturn ? RETURN_NONE_RE : WARRANTY_NONE_RE;
  const none = noneRe.exec(text) ?? (isReturn ? null : WARRANTY_LIFETIME_RE.exec(text));
  if (none) {
    prov.record(field, none[0], WARRANTY_LIFETIME_RE.test(none[0]) ? 'lifetime_warranty' : undefined);
    return { source: 'none' };
  }
  const standard = (isReturn ? RETURN_STANDARD_RE : WARRANTY_STANDARD_RE).exec(text);
  if (standard && prov.record(field, standard[0])) return { source: 'standard' };
  return { source: 'unprinted' };
}

export const genericPos: ReceiptTemplate = {
  name: 'genericPos',
  parse(text: string, _ctx: ParserContext = {}): ParsedReceipt {
    const prov = new ProvenanceTracker(text);
    const common = readCommonFields(text, prov);
    const return_term = readTermSpec(text, 'return_term', prov);
    const warranty_term = readTermSpec(text, 'warranty_term', prov);
    return { ...common, return_term, warranty_term, is_recurring: false, provenance: prov.entries };
  },
};
