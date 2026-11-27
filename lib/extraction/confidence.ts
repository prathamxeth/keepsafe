// Deterministic extraction confidence (integer 0-100) and the balance delta it uses.
// Integer arithmetic only. Sums use BigInt so they stay exact even beyond 2^53.

import type { ExtractedReceipt } from './types';
import { isRealCalendarDate } from './schema';

export type ConfidenceInput = Pick<
  ExtractedReceipt,
  'merchant' | 'purchase_date' | 'currency' | 'line_items' | 'tax_minor' | 'tip_minor' | 'total_minor'
>;

/** AC 2.1: the printed total may differ from the computed sum by at most 1 minor unit. */
export const BALANCE_TOLERANCE_MINOR = 1;

/**
 * Balance delta: total - (sum(line items) + tax + tip). A null tax or tip counts as 0.
 * Returns null when total_minor is null (there is nothing to balance against).
 * The result is clamped to the safe-integer range, which cannot happen for any
 * amount a receipt realistically holds.
 */
export function computeBalanceDelta(r: ConfidenceInput): number | null {
  if (r.total_minor === null) return null;
  let sum = BigInt(r.tax_minor ?? 0) + BigInt(r.tip_minor ?? 0);
  for (const item of r.line_items) sum += BigInt(item.amount_minor);
  const delta = BigInt(r.total_minor) - sum;
  const max = BigInt(Number.MAX_SAFE_INTEGER);
  if (delta > max) return Number.MAX_SAFE_INTEGER;
  if (delta < -max) return -Number.MAX_SAFE_INTEGER;
  return Number(delta);
}

/** True when the delta is within +/-1 minor unit. A null total never balances. */
export function isBalanced(r: ConfidenceInput): boolean {
  const delta = computeBalanceDelta(r);
  return delta !== null && Math.abs(delta) <= BALANCE_TOLERANCE_MINOR;
}

/**
 * Confidence score table:
 *   merchant non-null 20, purchase_date valid 20, total non-null 25, currency non-null 5,
 *   at least one line item 10, balance delta within +/-1: 20.
 * Null total rule: returns 0 whenever total_minor is null, whatever the other fields hold.
 */
export function computeConfidence(r: ConfidenceInput): number {
  if (r.total_minor === null) return 0;
  let score = 25;
  if (r.merchant !== null && r.merchant.trim().length > 0) score += 20;
  if (r.purchase_date !== null && isRealCalendarDate(r.purchase_date)) score += 20;
  if (r.currency !== null) score += 5;
  if (r.line_items.length > 0) score += 10;
  if (isBalanced(r)) score += 20;
  return score;
}
