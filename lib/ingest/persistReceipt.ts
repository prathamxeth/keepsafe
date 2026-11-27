// persistReceipt(): writes one validated receipt in a single transaction.
//
// Steps 1-4 and 6 of the design's "Persist in a single transaction", plus the deadline part
// of step 5 (deadline columns and the return_window / warranty_expiry alerts), then recurring
// price-hike detection (lib/recurring), which also re-evaluates the nearest later receipt of
// the series so ingest order does not matter. The function uses only the `db` handle it is given and never
// touches the getDb() singleton.
import type { Database } from 'better-sqlite3';
import { findReceiptIdByHash } from '../db/queries';
import { addDays } from '../deadlines';
import { detectRecurring } from '../recurring/detect';
import { merchantKey, seriesKey } from '../recurring/normalize';
import { computeBalanceDelta } from '../extraction/confidence';
import type { ValidationResult } from '../extraction/validate';

export type ValidatedReceipt = Extract<ValidationResult, { status: 'ok' }>;

/** Everything about the file that is not part of the extraction. */
export interface PersistContext {
  /** Lowercase hex SHA-256 of the exact file bytes. */
  sha256: string;
  originalFilename: string;
  /** e.g. data/vault/<sha256>.<ext> */
  storedPath: string;
  mimeType: string;
  source: 'watcher' | 'upload' | 'email' | 'seed';
  sourceMeta?: unknown;
}

export type PersistResult =
  | { status: 'created' | 'needs_review'; receiptId: number }
  | { status: 'duplicate'; receiptId: number };

interface StoredDeadline {
  days: number;
  date: string;
  isEstimated: 0 | 1;
}

/**
 * The stored deadline for a window. `days` was computed as daysBetween(purchase, deadline), so
 * addDays(purchase, days) reproduces the date. No purchase date, or a date that cannot be
 * represented, gives no deadline at all (days, date and flag stay null together).
 */
function storedDeadline(
  purchase: string | null,
  window: { days: number; is_estimated: boolean } | null,
): StoredDeadline | null {
  if (purchase === null || window === null) return null;
  try {
    return { days: window.days, date: addDays(purchase, window.days), isEstimated: window.is_estimated ? 1 : 0 };
  } catch (e) {
    if (e instanceof RangeError) return null;
    throw e;
  }
}

/** Thrown inside the transaction to roll it back when the hash already exists. */
class DuplicateSignal extends Error {}

export function persistReceipt(
  db: Database,
  validated: ValidatedReceipt,
  ctx: PersistContext,
): PersistResult {
  const r = validated.receipt;
  // Measured delta from the validated items. A null total has nothing to balance
  // against, so the stored value is the placeholder 0.
  const balanceDelta = computeBalanceDelta(r) ?? 0;
  const merchant_key = r.merchant === null ? null : merchantKey(r.merchant) || null;
  const series_key = seriesKey(r.merchant, r.line_items);
  const returnDeadline = storedDeadline(r.purchase_date, r.return_window);
  const warrantyDeadline = storedDeadline(r.purchase_date, r.warranty);

  const run = db.transaction((): PersistResult => {
    // 1. Race-safe dedup. No row back means another ingest already stored this hash.
    const inserted = db
      .prepare(
        `INSERT INTO receipts (
           file_sha256, original_filename, stored_path, mime_type, source, source_meta,
           merchant, purchase_date, currency, minor_unit_exponent,
           tax_minor, tip_minor, total_minor, balance_delta_minor,
           return_window_days, return_window_is_estimated, return_deadline,
           warranty_days, warranty_is_estimated, warranty_expires_on,
           merchant_key, series_key,
           extraction_method, confidence, needs_review, review_reasons
         ) VALUES (
           @file_sha256, @original_filename, @stored_path, @mime_type, @source, @source_meta,
           @merchant, @purchase_date, @currency, @minor_unit_exponent,
           @tax_minor, @tip_minor, @total_minor, @balance_delta_minor,
           @return_window_days, @return_window_is_estimated, @return_deadline,
           @warranty_days, @warranty_is_estimated, @warranty_expires_on,
           @merchant_key, @series_key,
           @extraction_method, @confidence, @needs_review, @review_reasons
         ) ON CONFLICT(file_sha256) DO NOTHING RETURNING id`,
      )
      .get({
        file_sha256: ctx.sha256,
        original_filename: ctx.originalFilename,
        stored_path: ctx.storedPath,
        mime_type: ctx.mimeType,
        source: ctx.source,
        source_meta: ctx.sourceMeta === undefined ? null : JSON.stringify(ctx.sourceMeta),
        merchant: r.merchant,
        purchase_date: r.purchase_date,
        currency: r.currency,
        minor_unit_exponent: r.minor_unit_exponent,
        tax_minor: r.tax_minor,
        tip_minor: r.tip_minor,
        total_minor: r.total_minor,
        balance_delta_minor: balanceDelta,
        return_window_days: returnDeadline?.days ?? null,
        return_window_is_estimated: returnDeadline?.isEstimated ?? 0,
        return_deadline: returnDeadline?.date ?? null,
        warranty_days: warrantyDeadline?.days ?? null,
        warranty_is_estimated: warrantyDeadline?.isEstimated ?? 0,
        warranty_expires_on: warrantyDeadline?.date ?? null,
        merchant_key,
        series_key,
        extraction_method: r.extraction_method,
        confidence: r.confidence,
        needs_review: r.needs_review ? 1 : 0,
        review_reasons: JSON.stringify(r.review_reasons),
      }) as { id: number } | undefined;

    if (!inserted) throw new DuplicateSignal();
    const receiptId = inserted.id;

    // 2. Line items, in order.
    const insertItem = db.prepare(
      `INSERT INTO line_items (receipt_id, position, description, quantity, amount_minor)
       VALUES (?, ?, ?, ?, ?)`,
    );
    r.line_items.forEach((item, position) => {
      insertItem.run(receiptId, position, item.description, item.quantity, item.amount_minor);
    });

    // 3. balance_delta_minor was computed above and written with the insert.

    // 4. Flagged receipts get a needs_review alert, severity warning.
    if (r.needs_review) {
      db.prepare(`INSERT INTO alerts (receipt_id, type, message, severity) VALUES (?, 'needs_review', ?, 'warning')`).run(
        receiptId,
        r.review_reasons.length > 0
          ? `Needs review: ${r.review_reasons.join(', ')}`
          : 'Needs review',
      );
    }

    // 5. Deadline alerts, one per non-null deadline, due on the deadline date (severity info).
    const insertDeadlineAlert = db.prepare(
      `INSERT INTO alerts (receipt_id, type, message, due_on) VALUES (?, ?, ?, ?)`,
    );
    if (returnDeadline) {
      insertDeadlineAlert.run(
        receiptId,
        'return_window',
        `Return window ends ${returnDeadline.date}${returnDeadline.isEstimated ? ' (estimated: standard 30-day policy assumed)' : ''}`,
        returnDeadline.date,
      );
    }
    if (warrantyDeadline) {
      insertDeadlineAlert.run(
        receiptId,
        'warranty_expiry',
        `Warranty expires ${warrantyDeadline.date}${warrantyDeadline.isEstimated ? ' (estimated: standard 365-day warranty assumed)' : ''}`,
        warrantyDeadline.date,
      );
    }

    // 5b. Recurring and price-hike detection, then the nearest later receipt of the series.
    detectRecurring(db, receiptId);
    // 6. Commit happens when this function returns. Any throw rolls everything back.
    return { status: r.needs_review ? 'needs_review' : 'created', receiptId };
  });

  try {
    // IMMEDIATE takes the write lock up front, so a concurrent writer waits (busy_timeout)
    // instead of failing later with a stale snapshot.
    return run.immediate();
  } catch (err) {
    if (err instanceof DuplicateSignal) {
      const existing = findReceiptIdByHash(db, ctx.sha256);
      if (existing === null) throw new Error('Duplicate hash reported but no receipt found');
      return { status: 'duplicate', receiptId: existing };
    }
    throw err;
  }
}
