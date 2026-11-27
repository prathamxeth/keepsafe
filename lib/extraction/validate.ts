// validateExtraction(): the gate between extraction and persistence.
//
// Structural failure (hard): the zod schema rejects the input. Result is `failed`.
// Semantic failure (soft): the shape is valid but a rule fails. The receipt is
// flagged needs_review with ReviewReasons appended. No extracted value is changed.
// Only `confidence`, which is derived data, is (re)computed by computeConfidence().

import type { z } from 'zod';
import { CONFIDENCE_THRESHOLD } from '../config';
import { BALANCE_TOLERANCE_MINOR, computeBalanceDelta, computeConfidence } from './confidence';
import { ExtractedReceiptSchema } from './schema';
import type { ExtractedReceipt, ReviewReason } from './types';

export type ValidationResult =
  | {
      status: 'ok';
      /** Same values as the input; needs_review, review_reasons and confidence are updated. */
      receipt: ExtractedReceipt;
      /** Measured balance delta, or the placeholder 0 when total_minor is null. */
      balance_delta_minor: number;
    }
  | {
      status: 'failed';
      /** Up to the first 5 zod issues, formatted as "<path>: <message>". */
      reasons: string[];
      issues: z.core.$ZodIssue[];
    };

export interface ValidateOptions {
  /** Defaults to CONFIDENCE_THRESHOLD from lib/config. */
  confidenceThreshold?: number;
}

const MAX_REASONS = 5;

function formatIssue(issue: z.core.$ZodIssue): string {
  const path = issue.path.map(String).join('.');
  return path ? `${path}: ${issue.message}` : issue.message;
}

export function validateExtraction(input: unknown, options: ValidateOptions = {}): ValidationResult {
  const threshold = options.confidenceThreshold ?? CONFIDENCE_THRESHOLD;

  const parsed = ExtractedReceiptSchema.safeParse(input);
  if (!parsed.success) {
    const issues = parsed.error.issues;
    return { status: 'failed', reasons: issues.slice(0, MAX_REASONS).map(formatIssue), issues };
  }

  const data: ExtractedReceipt = parsed.data;
  const reasons: ReviewReason[] = [...data.review_reasons];
  const add = (reason: ReviewReason): void => {
    if (!reasons.includes(reason)) reasons.push(reason);
  };

  // Null core fields.
  if (data.merchant === null) add('missing_merchant');
  if (data.purchase_date === null) add('missing_purchase_date');
  if (data.currency === null && !reasons.includes('currency_ambiguous')) add('missing_currency');

  const confidence = computeConfidence(data);
  let balanceDelta = 0;

  if (data.total_minor === null) {
    // Null total: flag it and skip every balance rule. Confidence is already 0 and the
    // delta 0 is a placeholder. low_confidence is not added: total_unreadable explains it.
    add('total_unreadable');
  } else {
    const delta = computeBalanceDelta(data);
    balanceDelta = delta ?? 0;
    if (Math.abs(balanceDelta) > BALANCE_TOLERANCE_MINOR) {
      add('balance_mismatch');
      if (data.tax_minor === null || data.tip_minor === null) add('tax_or_tip_unreadable');
    }
    if (confidence < threshold) add('low_confidence');
  }

  const receipt: ExtractedReceipt = {
    ...data,
    line_items: data.line_items.map((item) => ({ ...item })),
    return_window: data.return_window ? { ...data.return_window } : null,
    warranty: data.warranty ? { ...data.warranty } : null,
    confidence,
    needs_review: data.needs_review || reasons.length > 0,
    review_reasons: reasons,
  };
  return { status: 'ok', receipt, balance_delta_minor: balanceDelta };
}
