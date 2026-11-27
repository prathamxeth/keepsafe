// Builds and persists one-item recurring-bill receipts straight through persistReceipt().
import type { Database } from 'better-sqlite3';
import type { ExtractedReceipt } from '@/lib/extraction/types';
import { validateExtraction } from '@/lib/extraction/validate';
import { sha256 } from '@/lib/ingest/hash';
import { persistReceipt } from '@/lib/ingest/persistReceipt';

export interface BillSpec {
  merchant?: string | null;
  item?: string;
  date: string;
  total: number;
  currency?: string;
  exponent?: number;
  /** Extra text mixed into the hash so equal bills on one date are still distinct files. */
  salt?: string;
  needsReview?: boolean;
}

let counter = 0;

/** Persists one bill and returns its receipt id. */
export function persistBill(db: Database, b: BillSpec): number {
  const currency = b.currency ?? 'USD';
  const receipt: ExtractedReceipt = {
    merchant: b.merchant === undefined ? 'StreamFlix' : b.merchant,
    purchase_date: b.date,
    currency,
    minor_unit_exponent: b.exponent ?? 2,
    line_items: [{ description: b.item ?? 'Premium Plan', quantity: 1, amount_minor: b.total }],
    tax_minor: null,
    tip_minor: null,
    total_minor: b.total,
    return_window: null,
    warranty: null,
    is_recurring: false,
    extraction_method: 'deterministic',
    confidence: 0,
    needs_review: b.needsReview ?? false,
    review_reasons: [],
  };
  const v = validateExtraction(receipt);
  if (v.status !== 'ok') throw new Error(`bill failed validation: ${JSON.stringify(v)}`);
  const name = `bill-${++counter}-${b.salt ?? ''}-${b.date}-${b.total}`;
  const r = persistReceipt(db, v, {
    sha256: sha256(new TextEncoder().encode(name)),
    originalFilename: `${name}.txt`,
    storedPath: `data/vault/${name}.txt`,
    mimeType: 'text/plain',
    source: 'seed',
  });
  if (r.status === 'duplicate') throw new Error('unexpected duplicate');
  return r.receiptId;
}

export interface HikeRow {
  id: number;
  is_recurring: number;
  price_hike_detected: number;
  price_hike_delta_minor: number | null;
  series_key: string | null;
  merchant_key: string | null;
}

export const hikeRow = (db: Database, id: number): HikeRow =>
  db
    .prepare('SELECT id, is_recurring, price_hike_detected, price_hike_delta_minor, series_key, merchant_key FROM receipts WHERE id = ?')
    .get(id) as HikeRow;

export interface HikeAlert {
  receipt_id: number;
  message: string;
  delta_minor: number | null;
  related_receipt_id: number | null;
  severity: string;
  resolved_at: string | null;
}

export const hikeAlerts = (db: Database, receiptId?: number): HikeAlert[] =>
  db
    .prepare(
      `SELECT receipt_id, message, delta_minor, related_receipt_id, severity, resolved_at FROM alerts
       WHERE type = 'price_hike' AND (@id IS NULL OR receipt_id = @id) ORDER BY receipt_id`,
    )
    .all({ id: receiptId ?? null }) as HikeAlert[];
