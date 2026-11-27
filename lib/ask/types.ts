import type { ParsedFilter } from './parseQuestion';

export type CitationField = 'total' | 'warranty_expires_on' | 'return_deadline' | 'line_item' | 'price_hike';

/** One stored fact that the answer relies on. Every value is copied from the database. */
export interface Citation {
  kind: 'receipt' | 'aggregate';
  /** Exact receipts.id. Null for an aggregate. */
  receipt_id: number | null;
  /** Aggregate only: the receipts that were summed. */
  receipt_ids?: number[];
  field: CitationField;
  /** Exact stored integer. Null only when the receipt has no readable total. */
  amount_minor: number | null;
  currency: string | null;
  /** formatMoneyCode(), for example "USD 349.99". Null when there is no amount or no currency. */
  amount_display: string | null;
  /** The deadline, or the purchase date for a `total` or `line_item` citation. */
  date: string | null;
  /** Date of purchase, when the answer mentions it. */
  purchase_date: string | null;
  merchant: string | null;
  /** Description of the first line item. The answer may name it. */
  item: string | null;
  is_estimated: boolean;
  needs_review: boolean;
  /** `price_hike` only: the exact stored increase, and its display. */
  delta_minor?: number | null;
  delta_display?: string | null;
}

/**
 * A personal document an answer relies on. It holds the document's type and expiry date only: never
 * an ID number, a masked identifier, a title or a holder name.
 */
export interface DocumentCitation {
  kind: 'document';
  document_id: number;
  doc_type: 'aadhaar' | 'pan' | 'passport' | 'driving_license' | 'insurance' | 'certificate' | 'other';
  label: string;
  expires_on: string | null;
  /** Whole days from today to expires_on. Negative once passed. Null when there is no expiry date. */
  days_left: number | null;
  needs_review: boolean;
}

export interface AskResponse {
  status: 'answered' | 'not_found';
  answer: string;
  /** Receipt citations. Empty if and only if status is 'not_found' for a receipt question. */
  citations: Citation[];
  /** Present only for an answer about personal documents, which cites these instead of receipts. */
  documents?: DocumentCitation[];
  /** How the question was read, echoed so the UI can show it. */
  filter: ParsedFilter;
  phrasing: 'template' | 'llm';
}

export type Phraser = (input: { question: string; answer: string; citations: Citation[] }) => Promise<string>;
