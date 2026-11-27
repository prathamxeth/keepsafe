// Verification of an Ask My Drawer answer against its citations. Every answer is checked, the
// deterministic template and an LLM rewording alike. An answer is grounded when nothing in it
// that looks like a fact is missing from the citations:
//   - every money token equals some citation's amount_display (or delta_display),
//   - every "#<id>" is a cited receipt id,
//   - every date is a cited date,
//   - every other number is a count of citations (receipts cited, or receipts in an aggregate),
//   - every aggregate equals the integer sum of the receipts it names.
// Merchant and item names are opaque text from the citations: they are removed before the digits
// are checked, so "Studio 54" or "WH-1000XM5" does not read as a number.
import type { Citation } from './types';

export interface Verification {
  ok: boolean;
  problems: string[];
}

const MONEY_CODE_RE = /-?[A-Z]{3} \d[\d,]*(?:\.\d+)?/g;
/** A currency symbol before a number is never a citation display, so it is a violation. */
const MONEY_SYMBOL_RE = /[$€£₹¥￥]\s?\d[\d,]*(?:\.\d+)?/g;
const ID_RE = /#(\d+)/g;
const DATE_RE = /\d{4}-\d{2}-\d{2}/g;
const NUMBER_RE = /\d+/g;

function nonEmpty(s: string | null | undefined): s is string {
  return typeof s === 'string' && s !== '';
}

/** Removes every occurrence of each name, longest first, so a name inside another goes with it. */
function stripNames(text: string, names: string[]): string {
  let out = text;
  for (const name of [...new Set(names)].sort((a, b) => b.length - a.length)) out = out.split(name).join(' ');
  return out;
}

export function verifyAnswer(answer: string, citations: Citation[]): Verification {
  const problems: string[] = [];
  const receipts = citations.filter((c) => c.kind === 'receipt');
  const aggregates = citations.filter((c) => c.kind === 'aggregate');

  const displays = new Set<string>();
  const ids = new Set<number>();
  const dates = new Set<string>();
  const names: string[] = [];
  const counts = new Set<string>([String(citations.length), String(receipts.length)]);
  for (const c of citations) {
    if (nonEmpty(c.amount_display)) displays.add(c.amount_display);
    if (nonEmpty(c.delta_display)) displays.add(c.delta_display);
    if (c.receipt_id !== null) ids.add(c.receipt_id);
    if (nonEmpty(c.date)) dates.add(c.date);
    if (nonEmpty(c.purchase_date)) dates.add(c.purchase_date);
    if (nonEmpty(c.merchant)) names.push(c.merchant);
    if (nonEmpty(c.item)) names.push(c.item);
    if (c.kind === 'aggregate') counts.add(String(c.receipt_ids?.length ?? 0));
  }

  let text = stripNames(answer, names);

  // Money, in the order a reader sees it: ISO-code form first, then any symbol form.
  for (const token of text.match(MONEY_CODE_RE) ?? []) {
    if (!displays.has(token)) problems.push(`money amount not in the citations: ${token}`);
  }
  text = text.replace(MONEY_CODE_RE, ' ');
  for (const token of text.match(MONEY_SYMBOL_RE) ?? []) problems.push(`money amount not in the citations: ${token}`);
  text = text.replace(MONEY_SYMBOL_RE, ' ');

  for (const m of text.matchAll(ID_RE)) {
    if (!ids.has(Number(m[1]))) problems.push(`receipt id not in the citations: #${m[1]}`);
  }
  text = text.replace(ID_RE, ' ');

  for (const token of text.match(DATE_RE) ?? []) {
    if (!dates.has(token)) problems.push(`date not in the citations: ${token}`);
  }
  text = text.replace(DATE_RE, ' ');

  for (const token of text.match(NUMBER_RE) ?? []) {
    if (!counts.has(token)) problems.push(`number not in the citations: ${token}`);
  }

  // Aggregates: the sum of the cited receipts, in the same currency, exactly.
  for (const agg of aggregates) {
    const members = agg.receipt_ids ?? [];
    const rows = members.map((id) => receipts.find((r) => r.receipt_id === id));
    if (rows.some((r) => r === undefined)) {
      problems.push('aggregate names a receipt that is not cited');
      continue;
    }
    let sum = BigInt(0);
    for (const r of rows as Citation[]) {
      if (r.currency !== agg.currency) problems.push(`aggregate mixes currencies: ${String(agg.currency)} and ${String(r.currency)}`);
      if (r.amount_minor === null) problems.push(`aggregate includes receipt #${r.receipt_id} with no amount`);
      else sum += BigInt(r.amount_minor);
    }
    if (agg.amount_minor === null || BigInt(agg.amount_minor) !== sum) {
      problems.push(`aggregate ${String(agg.amount_minor)} is not the sum of its receipts (${sum})`);
    }
  }

  return { ok: problems.length === 0, problems };
}
