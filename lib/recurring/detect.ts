// Recurring-bill and price-hike detection (AC 2.3). Runs inside persistReceipt()'s transaction
// after the receipt row exists, and uses only the handle it is given.
//
// A receipt R is part of a recurring series when an earlier receipt of the same series_key and
// currency exists and the gap to the most recent one falls inside a cadence band. The baseline
// is that most recent prior total, so after a hike the new price is the baseline and the next
// unchanged bill does not alert again. Only the latest gap is checked: one skipped or late bill
// earlier in the history must not hide a later hike.
import type { Database } from 'better-sqlite3';
import { PRICE_HIKE_THRESHOLD_PCT } from '../config';
import { daysBetween } from '../deadlines';
import { formatMoneyCode } from '../extraction/money';
import { formatTenths, isPriceHike, percentTenths } from './threshold';

export type CadenceName = 'weekly' | 'monthly' | 'quarterly' | 'yearly';
export const CADENCE_BANDS: readonly { name: CadenceName; min: number; max: number }[] = [
  { name: 'weekly', min: 6, max: 8 },
  { name: 'monthly', min: 27, max: 33 },
  { name: 'quarterly', min: 88, max: 94 },
  { name: 'yearly', min: 360, max: 371 },
];

/** Increase of this percentage or more is `critical` (a design constant, not from the requirements). */
export const PRICE_HIKE_CRITICAL_PCT = 20;

/** The band that contains the gap, or null. The bands do not overlap. */
export function cadenceFor(gapDays: number): CadenceName | null {
  return CADENCE_BANDS.find((b) => gapDays >= b.min && gapDays <= b.max)?.name ?? null;
}

export type HikeSeverity = 'warning' | 'critical';
export function hikeSeverity(oldMinor: number, newMinor: number): HikeSeverity {
  return isPriceHike(oldMinor, newMinor, PRICE_HIKE_CRITICAL_PCT) ? 'critical' : 'warning';
}

interface ReceiptRow {
  id: number;
  merchant: string | null;
  merchant_key: string | null;
  series_key: string | null;
  currency: string | null;
  minor_unit_exponent: number | null;
  purchase_date: string | null;
  total_minor: number | null;
  needs_review: number;
}

interface PriorRow {
  id: number;
  purchase_date: string;
  total_minor: number;
}

export interface Detection {
  isRecurring: boolean;
  hike: { priorId: number; deltaMinor: number; severity: HikeSeverity } | null;
}

const NOT_RECURRING: Detection = { isRecurring: false, hike: null };

/** A row can take part in a series only with a readable, positive, unflagged price and a date. */
function eligible(r: ReceiptRow): r is ReceiptRow & {
  merchant_key: string;
  series_key: string;
  currency: string;
  purchase_date: string;
  total_minor: number;
  minor_unit_exponent: number;
} {
  return (
    r.needs_review === 0 &&
    r.merchant_key !== null &&
    r.series_key !== null &&
    r.currency !== null &&
    r.minor_unit_exponent !== null &&
    r.purchase_date !== null &&
    r.total_minor !== null &&
    r.total_minor > 0
  );
}

function loadReceipt(db: Database, id: number): ReceiptRow | undefined {
  return db
    .prepare(
      `SELECT id, merchant, merchant_key, series_key, currency, minor_unit_exponent, purchase_date, total_minor, needs_review
       FROM receipts WHERE id = ?`,
    )
    .get(id) as ReceiptRow | undefined;
}

function findPrior(db: Database, r: ReceiptRow & { merchant_key: string; series_key: string; currency: string; purchase_date: string }): PriorRow | undefined {
  return db
    .prepare(
      `SELECT id, purchase_date, total_minor FROM receipts
       WHERE merchant_key = @m AND series_key = @s AND currency = @c
         AND needs_review = 0 AND total_minor > 0
         AND purchase_date < @d AND id <> @id
       ORDER BY purchase_date DESC, id DESC LIMIT 1`,
    )
    .get({ m: r.merchant_key, s: r.series_key, c: r.currency, d: r.purchase_date, id: r.id }) as PriorRow | undefined;
}

function findNextLater(db: Database, r: ReceiptRow & { merchant_key: string; series_key: string; currency: string; purchase_date: string }): number | undefined {
  const row = db
    .prepare(
      `SELECT id FROM receipts
       WHERE merchant_key = @m AND series_key = @s AND currency = @c
         AND needs_review = 0 AND total_minor > 0
         AND purchase_date > @d
       ORDER BY purchase_date ASC, id ASC LIMIT 1`,
    )
    .get({ m: r.merchant_key, s: r.series_key, c: r.currency, d: r.purchase_date }) as { id: number } | undefined;
  return row?.id;
}

/** Message from stored integers only, e.g. "Acme: USD 15.49 -> USD 17.99 (+USD 2.50, +16.1%)". */
export function hikeMessage(label: string, currency: string, exponent: number, oldMinor: number, newMinor: number): string {
  const f = (n: number): string => formatMoneyCode(n, currency, exponent);
  return `${label}: ${f(oldMinor)} -> ${f(newMinor)} (+${f(newMinor - oldMinor)}, +${formatTenths(percentTenths(oldMinor, newMinor))}%)`;
}

/**
 * Recomputes is_recurring, price_hike_detected, price_hike_delta_minor and the price_hike alert
 * for one receipt, from the rows currently in the database. Idempotent: running it again changes
 * nothing. A receipt that cannot take part in a series (needs review, no date, no price, no
 * series key) is left exactly as it is.
 */
export function evaluateReceipt(db: Database, receiptId: number, thresholdPct: number = PRICE_HIKE_THRESHOLD_PCT): Detection | null {
  const r = loadReceipt(db, receiptId);
  if (!r || !eligible(r)) return null;

  let detection: Detection = NOT_RECURRING;
  const prior = findPrior(db, r);
  if (prior) {
    let gap: number | null = null;
    try {
      gap = daysBetween(prior.purchase_date, r.purchase_date);
    } catch (e) {
      if (!(e instanceof RangeError)) throw e; // a date outside the supported years joins no series
    }
    if (gap !== null && cadenceFor(gap) !== null) {
      detection = { isRecurring: true, hike: null };
      if (isPriceHike(prior.total_minor, r.total_minor, thresholdPct)) {
        detection = {
          isRecurring: true,
          hike: {
            priorId: prior.id,
            deltaMinor: r.total_minor - prior.total_minor,
            severity: hikeSeverity(prior.total_minor, r.total_minor),
          },
        };
      }
    }
  }

  db.prepare(
    `UPDATE receipts SET is_recurring = @rec, price_hike_detected = @hike, price_hike_delta_minor = @delta WHERE id = @id`,
  ).run({
    id: r.id,
    rec: detection.isRecurring ? 1 : 0,
    hike: detection.hike ? 1 : 0,
    delta: detection.hike ? detection.hike.deltaMinor : null,
  });

  if (detection.hike && prior) {
    // A resolved alert is not reopened: the update only touches an unresolved one.
    db.prepare(
      `INSERT INTO alerts (receipt_id, type, message, delta_minor, related_receipt_id, severity)
       VALUES (@rid, 'price_hike', @msg, @delta, @prior, @sev)
       ON CONFLICT (receipt_id, type) DO UPDATE SET
         message = excluded.message, delta_minor = excluded.delta_minor,
         related_receipt_id = excluded.related_receipt_id, severity = excluded.severity
       WHERE alerts.resolved_at IS NULL`,
    ).run({
      rid: r.id,
      msg: hikeMessage(r.merchant ?? 'Recurring bill', r.currency, r.minor_unit_exponent, prior.total_minor, r.total_minor),
      delta: detection.hike.deltaMinor,
      prior: detection.hike.priorId,
      sev: detection.hike.severity,
    });
  } else {
    db.prepare(`DELETE FROM alerts WHERE receipt_id = ? AND type = 'price_hike'`).run(r.id);
  }
  return detection;
}

/**
 * Detection for a newly stored receipt, then for the nearest later receipt of the same series,
 * whose baseline may now be this one. The later receipt's flag and alert are upserted, or
 * cleared when it no longer qualifies, so ingest order does not matter.
 */
export function detectRecurring(db: Database, receiptId: number, thresholdPct: number = PRICE_HIKE_THRESHOLD_PCT): Detection | null {
  const r = loadReceipt(db, receiptId);
  if (!r || !eligible(r)) return null;
  const result = evaluateReceipt(db, receiptId, thresholdPct);
  const next = findNextLater(db, r);
  if (next !== undefined) evaluateReceipt(db, next, thresholdPct);
  return result;
}
