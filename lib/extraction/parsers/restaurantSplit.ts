// restaurantSplit: restaurant checks, including bills split between guests. Per-guest
// subtotals, split shares ("Guest 1 owes"), and gratuity lines are read by the shared
// reader. Returns and warranty do not apply to a meal, so both terms are `none`
// and no deadline is created.
import type { ParsedReceipt } from '../types';
import { countSignals } from './common';
import { ProvenanceTracker } from './provenance';
import { readCommonFields } from './reader';
import type { ParserContext, ReceiptTemplate } from './types';

const SIGNALS: readonly RegExp[] = [
  /\bguest\s*\d+\b/i,
  /\btable\s*(?:#|no\.?)?\s*\d+\b/i,
  /\bserver\b/i,
  /^(?:tip|gratuity|auto[\s-]?gratuity)\b/im,
  /\bsplit\b/i,
  /\bper\s+(?:person|guest)\b/i,
  /\bowes\b/i,
  /\b(?:dine[\s-]?in|party\s+of|covers)\b/i,
];
/** A document needs at least this many distinct restaurant signals. One alone (a tip line) is too weak. */
const MIN_SIGNALS = 2;

export const restaurantSplit: ReceiptTemplate = {
  name: 'restaurantSplit',
  applies: (text) => countSignals(text, SIGNALS) >= MIN_SIGNALS,
  parse(text: string, _ctx: ParserContext = {}): ParsedReceipt {
    const prov = new ProvenanceTracker(text);
    const common = readCommonFields(text, prov);
    return {
      ...common,
      return_term: { source: 'none' },
      warranty_term: { source: 'none' },
      is_recurring: false,
      provenance: prov.entries,
    };
  },
};
