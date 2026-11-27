// subscriptionInvoice: SaaS and streaming invoices. The purchase date is the invoice (or
// billing) date, never the billing period or the next billing date. Returns and warranty
// do not apply, so both terms are `none`. `is_recurring` is only a candidate set from the
// wording: whether the receipt really belongs to a recurring series is decided later by
// price-hike detection, which needs an earlier invoice (Wave 5).
import type { ParsedReceipt } from '../types';
import { countSignals } from './common';
import { ProvenanceTracker } from './provenance';
import { readCommonFields } from './reader';
import type { ParserContext, ReceiptTemplate } from './types';

const SIGNALS: readonly RegExp[] = [
  /\bsubscription\b/i,
  /\b(?:auto[\s-]?)?renew(?:s|al|ed)?\b/i,
  /\brecurring\b/i,
  /\bbilling\s+(?:period|cycle)\b/i,
  /\bnext\s+(?:billing|payment)\s+date\b/i,
  /\b(?:monthly|annual|yearly)\s+(?:plan|membership|subscription)\b/i,
];
const MIN_SIGNALS = 2;

export const subscriptionInvoice: ReceiptTemplate = {
  name: 'subscriptionInvoice',
  applies: (text) => countSignals(text, SIGNALS) >= MIN_SIGNALS,
  parse(text: string, _ctx: ParserContext = {}): ParsedReceipt {
    const prov = new ProvenanceTracker(text);
    const common = readCommonFields(text, prov);
    return {
      ...common,
      return_term: { source: 'none' },
      warranty_term: { source: 'none' },
      is_recurring: countSignals(text, SIGNALS) >= MIN_SIGNALS,
      provenance: prov.entries,
    };
  },
};
