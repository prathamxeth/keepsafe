// Structural validation of extractor output (zod). Every tier (deterministic, OCR,
// vision) passes through ExtractedReceiptSchema before any database write.
// All amounts are safe integers in minor units. Floats are rejected.

import { z } from 'zod';
import type { ExtractedReceipt, ReviewReason } from './types';

/** Every ReviewReason, as a runtime list for zod. */
export const REVIEW_REASONS = [
  'missing_merchant',
  'missing_purchase_date',
  'total_unreadable',
  'missing_currency',
  'currency_ambiguous',
  'tax_or_tip_unreadable',
  'balance_mismatch',
  'low_confidence',
  'amount_unparseable',
  'vision_unverified',
] as const satisfies readonly ReviewReason[];

// Compile-time check that REVIEW_REASONS lists every member of ReviewReason.
type MissingReasons = Exclude<ReviewReason, (typeof REVIEW_REASONS)[number]>;
const _allReasonsListed: [MissingReasons] extends [never] ? true : never = true;
void _allReasonsListed;

/** True for a 'YYYY-MM-DD' string that names a real calendar date (leap years included). */
export function isRealCalendarDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= daysInMonth[month - 1];
}

const Minor = z.number().int().safe();
const Iso = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(isRealCalendarDate, { message: 'not a real calendar date' });
const Term = z.strictObject({
  days: z.number().int().safe().positive(),
  is_estimated: z.boolean(),
});

export const ExtractedReceiptSchema = z
  .strictObject({
    merchant: z.string().trim().min(1).nullable(),
    purchase_date: Iso.nullable(),
    currency: z.string().regex(/^[A-Z]{3}$/).nullable(),
    minor_unit_exponent: z.number().int().min(0).max(4).nullable(),
    line_items: z.array(
      z.strictObject({
        description: z.string().trim().min(1),
        quantity: z.number().int().safe().positive(),
        amount_minor: Minor, // negative for discounts
      }),
    ),
    tax_minor: Minor.nonnegative().nullable(),
    tip_minor: Minor.nonnegative().nullable(),
    // A null total is valid here. validateExtraction() flags it as total_unreadable.
    total_minor: Minor.nonnegative().nullable(),
    return_window: Term.nullable(),
    warranty: Term.nullable(),
    is_recurring: z.boolean(),
    extraction_method: z.enum(['deterministic', 'ocr', 'vision']),
    confidence: z.number().int().min(0).max(100),
    needs_review: z.boolean(),
    review_reasons: z.array(z.enum(REVIEW_REASONS)),
  })
  // The receipts table requires currency and exponent to be set together or not at all.
  .refine((r) => (r.currency === null) === (r.minor_unit_exponent === null), {
    message: 'currency and minor_unit_exponent must both be set or both be null',
    path: ['minor_unit_exponent'],
  });

export type ExtractedReceiptInput = z.input<typeof ExtractedReceiptSchema>;

// The schema output must stay assignable to the shared ExtractedReceipt type.
type SchemaOutput = z.output<typeof ExtractedReceiptSchema>;
const _assignable = (r: SchemaOutput): ExtractedReceipt => r;
void _assignable;
