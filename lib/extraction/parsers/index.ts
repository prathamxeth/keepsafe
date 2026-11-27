// Ordered template registry. Every template that applies to the document runs on the same
// text, and the result with the highest confidence wins. A tie goes to the earlier template
// in the list, which is what keeps the choice deterministic.
//
// The specialised templates come first and genericPos last. A specialised template only
// runs when the document shows its signals, and on a tie it should win because it knows
// that a restaurant bill or a subscription has no return window or warranty. genericPos
// always applies and is the fallback, so a retail receipt keeps its `unprinted` terms.
import { computeConfidence } from '../confidence';
import type { ParsedReceipt } from '../types';
import { genericPos } from './genericPos';
import { restaurantSplit } from './restaurantSplit';
import { subscriptionInvoice } from './subscriptionInvoice';
import { discardUnsourced } from './provenance';
import type { ParserContext, ReceiptTemplate } from './types';

export type { ParserContext, ReceiptTemplate } from './types';
export { ProvenanceTracker, discardUnsourced } from './provenance';

export const TEMPLATES: readonly ReceiptTemplate[] = [restaurantSplit, subscriptionInvoice, genericPos];

export interface ParseOutcome {
  template: string;
  parsed: ParsedReceipt;
  confidence: number;
}

export function parseReceipt(
  text: string,
  ctx: ParserContext = {},
  templates: readonly ReceiptTemplate[] = TEMPLATES,
): ParseOutcome {
  if (templates.length === 0) throw new RangeError('parseReceipt: no templates registered');
  let best: ParseOutcome | null = null;
  for (const template of templates) {
    if (template.applies && !template.applies(text, ctx)) continue;
    const parsed = discardUnsourced(template.parse(text, ctx));
    const confidence = computeConfidence(parsed);
    // Strictly greater: on a tie the earlier template stays.
    if (best === null || confidence > best.confidence) {
      best = { template: template.name, parsed, confidence };
    }
  }
  if (best === null) throw new RangeError('parseReceipt: no template applies to this document');
  return best;
}
