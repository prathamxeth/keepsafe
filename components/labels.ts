// Words for the codes the backend returns. No imports beyond types, so client components can use it.
import type { Intent } from '@/lib/ask/parseQuestion';
import type { ReviewReason } from '@/lib/extraction/types';

export const REVIEW_REASON_LABELS: Readonly<Record<ReviewReason, string>> = {
  missing_merchant: 'The merchant could not be read',
  missing_purchase_date: 'The purchase date could not be read',
  total_unreadable: 'The total could not be read',
  missing_currency: 'No currency is printed',
  currency_ambiguous: 'The currency is ambiguous (¥ can be JPY or CNY)',
  tax_or_tip_unreadable: 'The tax or tip could not be read',
  balance_mismatch: 'The items, tax and tip do not add up to the total',
  low_confidence: 'The text was hard to read',
  amount_unparseable: 'An amount on the receipt could not be read',
  vision_unverified: 'Read by the vision model and not cross-checked',
};

const INGEST_REASON_LABELS: Readonly<Record<string, string>> = {
  unsupported_type: 'Only PDF, PNG and JPEG files can be added',
  file_too_large: 'The file is larger than 10 MB',
  empty_file: 'The file is empty',
  invalid_file: 'The file could not be read',
  invalid_base64: 'The attachment is not valid base64',
  no_receipt_in_body: 'The email body has no receipt in it',
};

const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

export function reviewReasonLabel(reason: ReviewReason): string {
  return REVIEW_REASON_LABELS[reason];
}

/** A reason from an ingest result, in words. Unknown codes get a generic sentence, never the raw code. */
export function ingestReasonLabel(reason: string): string {
  if (has(INGEST_REASON_LABELS, reason)) return INGEST_REASON_LABELS[reason];
  if (has(REVIEW_REASON_LABELS, reason)) return REVIEW_REASON_LABELS[reason as ReviewReason];
  if (reason.startsWith('ocr_failed')) return 'The image could not be read';
  return 'The file could not be processed';
}

export const SOURCE_LABELS = { watcher: 'Inbox folder', upload: 'Upload', email: 'Email', seed: 'Sample data' } as const;

export const METHOD_LABELS = { deterministic: 'Text parser', ocr: 'OCR', vision: 'Vision model' } as const;

export const INTENT_LABELS: Readonly<Record<Intent, string>> = {
  warranty_expiry: 'Warranty expiry',
  return_deadline: 'Return deadline',
  total_spent: 'Total spent',
  price_hike: 'Price increase',
  find: 'Search',
};
