// Shared extraction types. This file has no runtime code and no imports, so any
// extraction module (parsers, schema, money, confidence) can depend on it.

export type ReviewReason =
  | 'missing_merchant'
  | 'missing_purchase_date'
  | 'total_unreadable'
  | 'missing_currency'
  | 'currency_ambiguous'
  | 'tax_or_tip_unreadable'
  | 'balance_mismatch'
  | 'low_confidence'
  | 'amount_unparseable'
  | 'vision_unverified';

export interface ExtractedLineItem {
  description: string;
  quantity: number; // positive integer
  amount_minor: number; // safe integer; negative for discounts
}

export interface ExtractedReceipt {
  merchant: string | null;
  purchase_date: string | null; // 'YYYY-MM-DD', a real calendar date
  currency: string | null; // ISO 4217 alpha-3
  minor_unit_exponent: number | null; // derived from the currency table
  line_items: ExtractedLineItem[];
  tax_minor: number | null;
  tip_minor: number | null;
  total_minor: number | null;
  return_window: { days: number; is_estimated: boolean } | null; // printed, or "standard" wording only
  warranty: { days: number; is_estimated: boolean } | null;
  is_recurring: boolean;
  extraction_method: 'deterministic' | 'ocr' | 'vision';
  confidence: number; // integer 0-100
  needs_review: boolean;
  review_reasons: ReviewReason[];
}

// Return-window and warranty terms as the parsers see them. These are declared
// here, not imported from lib/deadlines, so the parsers do not depend on that
// module (which stays import-free). The shapes match lib/deadlines.
export type TermUnit = 'days' | 'months' | 'years';
export interface Term {
  value: number; // integer >= 1
  unit: TermUnit;
}
export type TermSource = 'printed' | 'standard' | 'unprinted' | 'none';
export interface TermSpec {
  source: TermSource;
  term?: Term; // required when source = 'printed'
}

// One extracted value and the exact source substring it came from. A value
// without a source substring is discarded before validation.
export interface ProvenanceEntry {
  field: string; // e.g. 'total_minor', 'purchase_date', 'warranty'
  source: string; // the substring of the document text
  note?: string; // e.g. 'term_out_of_range'
}

// Output of a deterministic template parser, before validation and before
// deadlines are computed. Fields that were not found are null.
export interface ParsedReceipt {
  merchant: string | null;
  purchase_date: string | null;
  currency: string | null;
  minor_unit_exponent: number | null;
  line_items: ExtractedLineItem[];
  tax_minor: number | null;
  tip_minor: number | null;
  total_minor: number | null;
  return_term: TermSpec;
  warranty_term: TermSpec;
  is_recurring: boolean;
  review_reasons: ReviewReason[];
  provenance: ProvenanceEntry[];
}
