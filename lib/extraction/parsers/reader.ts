// Shared reader for the template parsers: merchant, purchase date, currency, line items,
// tax, tip and total. Templates differ in which documents they claim and in how they
// state return and warranty terms, not in how a printed amount is read. A field that is
// not found stays null. Nothing is estimated: amounts are only read when the currency
// (and so the minor-unit exponent) is known from the document itself.
import { parseMoney, resolveCurrency } from '../money';
import type { ExtractedLineItem, ParsedReceipt, ReviewReason } from '../types';
import {
  afterLabel,
  isAmountShaped,
  parseDate,
  splitLines,
  hasAmountMarker,
  splitTrailingAmount,
  stripPercent,
} from './common';
import { ProvenanceTracker } from './provenance';

// ---------------------------------------------------------------------------
// Line classification
// ---------------------------------------------------------------------------
const MERCHANT_LABEL_RE = /^(?:merchant|store|sold\s+by|vendor|retailer|seller)\s*[:\-]\s*(.+)$/i;
const DATE_LABEL_RE =
  /^(?:purchase\s+date|date\s+of\s+purchase|order\s+date|invoice\s+date|transaction\s+date|billing\s+date|billed\s+on|charged\s+on|payment\s+date|date\s+paid|date)\b\s*[:\-]?\s*(.+)$/i;
const NON_PURCHASE_DATE_RE =
  /\b(?:return|refund|exchange|expires?|expiry|warranty|due|valid|delivery|deliver|ship|shipped|until|before|by|renews?|next|period|through|cycle)\b/i;

const TOTAL_LABEL_RE =
  /^(?:grand\s+total|total(?:\s+(?:due|paid|amount|charged))?|amount\s+(?:due|paid)|balance\s+due)\b(.*)$/i;
const TAX_LABEL_RE = /^(?:(total|sales)\s+)?(?:tax|vat|gst|hst|pst)\b(.*)$/i;
const TIP_LABEL_RE = /^(?:tip|gratuity|auto[\s-]?gratuity)\b(.*)$/i;
/** Lines that start the summary block. Line items end where it begins. */
const SUMMARY_RE = /^(?:sub[\s-]?total|total|grand\s+total|amount\s+(?:due|paid)|balance\s+due|(?:total|sales)\s+tax|tax|vat|gst|hst|pst|tip|gratuity|auto[\s-]?gratuity)\b/i;
/** Payment and metadata lines that are never line items. */
const NON_ITEM_RE =
  /^(?:sub[\s-]?total|total|grand\s+total|amount|balance|change|cash|card|visa|mastercard|amex|debit|credit|payment|tendered|tel|phone|fax|receipt|order|invoice|ref|reference|trans(?:action)?|cashier|server|register|terminal|auth|approval|account|acct|date|time|qty|quantity|items|description|www|http)\b/i;
const NON_MERCHANT_LINE_RE =
  /^(?:(?:sales\s+|tax\s+|subscription\s+|payment\s+)?(?:receipt|invoice)|order\s+confirmation|thank\s+you\b.*|welcome\b.*|qty\b.*|item\b.*|description\b.*)$/i;
/** Header lines that carry a label (not a business name): "Receipt #12", "Tel: 555". */
const MERCHANT_META_RE =
  /^(?:(?:date|time|order|receipt|invoice|cashier|server|table|card|tel|phone|fax|ref|reference|transaction|register|terminal)\b\s*[:#\d]|www\.|https?:)/i;
const DISCOUNT_RE = /\b(?:discount|coupon|promo(?:tion|code)?|savings?|rebate)\b/i;
const HAS_LETTER_RE = /\p{L}/u;
const MAX_MERCHANT_LINES = 6;
const MAX_MERCHANT_LENGTH = 80;

/** Lines that are never items wherever the keyword sits: guest subtotals, split shares, billing periods. */
const NON_ITEM_ANYWHERE_RE = /\b(?:sub[\s-]?total|per\s+(?:person|guest)|owes|billing\s+period)\b/i;

function looksLikeMetadata(line: string): boolean {
  return NON_ITEM_RE.test(line) || NON_ITEM_ANYWHERE_RE.test(line) || parseDate(line) !== null;
}

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------
function readMerchant(lines: string[], prov: ProvenanceTracker): string | null {
  for (const line of lines) {
    const m = MERCHANT_LABEL_RE.exec(line);
    if (m) return prov.accept('merchant', m[1].trim(), m[1].trim());
  }
  for (const line of lines.slice(0, MAX_MERCHANT_LINES)) {
    if (line === '' || line.length > MAX_MERCHANT_LENGTH) continue;
    if (!HAS_LETTER_RE.test(line) || /^\d/.test(line) || line.includes('@')) continue;
    if (NON_MERCHANT_LINE_RE.test(line) || MERCHANT_META_RE.test(line)) continue;
    if (DATE_LABEL_RE.test(line) || parseDate(line) !== null) continue;
    // An item line has an amount with a decimal or a currency. A bare number is part of the
    // name: "Studio 54", "Shop 2".
    const trailing = splitTrailingAmount(line);
    if (trailing !== null && hasAmountMarker(trailing.amount)) continue;
    return prov.accept('merchant', line, line);
  }
  return null;
}

function readDate(lines: string[], prov: ProvenanceTracker): string | null {
  // A labelled date decides. If it cannot be read, no other date is substituted.
  for (const line of lines) {
    const m = DATE_LABEL_RE.exec(line);
    if (!m) continue;
    const d = parseDate(m[1]);
    return d ? prov.accept('purchase_date', d.iso, d.source) : null;
  }
  for (const line of lines.slice(0, 12)) {
    if (NON_PURCHASE_DATE_RE.test(line)) continue;
    const d = parseDate(line);
    if (d) return prov.accept('purchase_date', d.iso, d.source);
  }
  return null;
}

interface LabelledAmounts {
  total: number | null;
  tax: number | null;
  tip: number | null;
}

/** Parses the text after a label, or reports it as unparseable when it has an amount's shape. */
function readAmountAfterLabel(
  rest: string,
  exponent: number,
  unparseable: () => void,
): { minor: number } | null {
  const value = stripPercent(afterLabel(rest));
  if (!isAmountShaped(value)) return null;
  const minor = parseMoney(value, exponent);
  if (minor === null) {
    unparseable();
    return null;
  }
  return { minor };
}


export type CommonFields = Omit<ParsedReceipt, 'return_term' | 'warranty_term' | 'is_recurring' | 'provenance'>;

/** Reads every field except the terms. Provenance entries go to `prov`. */
export function readCommonFields(text: string, prov: ProvenanceTracker): CommonFields {
  const lines = splitLines(text);
  const reasons: ReviewReason[] = [];
  const addReason = (r: ReviewReason): void => {
    if (!reasons.includes(r)) reasons.push(r);
  };

  const merchant = readMerchant(lines, prov);
  const purchase_date = readDate(lines, prov);

  const cur = resolveCurrency(text);
  cur.review_reasons.forEach(addReason);
  const exponent = cur.minor_unit_exponent;

  const amounts: LabelledAmounts = { total: null, tax: null, tip: null };
  const lineItems: ExtractedLineItem[] = [];

  // Without a known exponent no amount can be read without guessing, so none is.
  if (exponent !== null) {
    const unparseable = (): void => addReason('amount_unparseable');
    const taxLines: { minor: number; source: string; isTotalTax: boolean }[] = [];
    let inSummary = false;

    for (const line of lines) {
      if (line === '') continue;
      // The summary block starts at the first subtotal, tax, tip, or total line that has an amount.
      if (SUMMARY_RE.test(line) && splitTrailingAmount(line) !== null) inSummary = true;

      const total = TOTAL_LABEL_RE.exec(line);
      if (total) {
        const a = readAmountAfterLabel(total[1], exponent, unparseable);
        if (a) {
          const v = prov.accept('total_minor', a.minor, line);
          if (v !== null) amounts.total = v; // the last labelled total wins (grand total)
        }
        continue;
      }
      const tax = TAX_LABEL_RE.exec(line);
      if (tax) {
        const a = readAmountAfterLabel(tax[2], exponent, unparseable);
        if (a) taxLines.push({ minor: a.minor, source: line, isTotalTax: /^total/i.test(line) });
        continue;
      }
      const tip = TIP_LABEL_RE.exec(line);
      if (tip) {
        const a = readAmountAfterLabel(tip[1], exponent, unparseable);
        if (a) amounts.tip = prov.accept('tip_minor', a.minor, line);
        continue;
      }
      if (inSummary || looksLikeMetadata(line)) continue;

      const parts = splitTrailingAmount(line);
      if (!parts) continue;
      // A bare integer such as "Store 24" is not an amount unless amounts have no decimals.
      if (exponent > 0 && !/[.,$€£₹¥￥]/.test(parts.amount)) continue;
      const minor = parseMoney(parts.amount, exponent);
      if (minor === null) {
        unparseable();
        continue;
      }
      if (DISCOUNT_RE.test(parts.description) && minor >= 0) continue; // sign would be a guess
      let description = parts.description.replace(/[\s.:\-–]+$/, '').trim();
      let quantity = 1;
      const lead = /^(\d{1,3})\s*[x×]\s+(.+)$/i.exec(description);
      const trail = /^(.+?)\s+[x×]\s*(\d{1,3})$/i.exec(description);
      if (lead && parseInt(lead[1], 10) >= 1) {
        quantity = parseInt(lead[1], 10);
        description = lead[2].trim();
      } else if (trail && parseInt(trail[2], 10) >= 1) {
        quantity = parseInt(trail[2], 10);
        description = trail[1].trim();
      }
      if (description === '') continue;
      const v = prov.accept(`line_items[${lineItems.length}]`, minor, line);
      if (v !== null) lineItems.push({ description, quantity, amount_minor: v });
    }

    if (taxLines.length > 0) {
      // A line labelled "Total tax" is the whole tax. Otherwise separate taxes (GST, PST) add up.
      const whole = taxLines.filter((t) => t.isTotalTax);
      const chosen = whole.length > 0 ? [whole[whole.length - 1]] : taxLines;
      const sum = chosen.reduce((acc, t) => acc + t.minor, 0);
      if (Number.isSafeInteger(sum)) amounts.tax = prov.accept('tax_minor', sum, chosen[chosen.length - 1].source);
      else addReason('amount_unparseable');
    }
  }


  return {
    merchant,
    purchase_date,
    currency: cur.currency,
    minor_unit_exponent: cur.minor_unit_exponent,
    line_items: lineItems,
    tax_minor: amounts.tax,
    tip_minor: amounts.tip,
    total_minor: amounts.total,
    review_reasons: reasons,
  };
}
