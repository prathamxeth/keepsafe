// D1 persistence for the Cloudflare ingestion path. It mirrors persistReceipt's columns, deadline
// alerts and recurring/price-hike semantics, but uses D1's asynchronous prepared statements.
import { PRICE_HIKE_THRESHOLD_PCT } from '@/lib/config';
import { daysBetween, addDays } from '@/lib/deadlines';
import { computeBalanceDelta } from '@/lib/extraction/confidence';
import { formatMoneyCode } from '@/lib/extraction/money';
import type { ValidatedReceipt } from '@/lib/ingest/persistReceipt';
import { merchantKey, seriesKey } from '@/lib/recurring/normalize';
import { formatTenths, isPriceHike, percentTenths } from '@/lib/recurring/threshold';
import type { D1Database } from '@/lib/db/driver';
import { cloudFindReceiptIdByHash } from '@/lib/db/cloudQueries';

const PRICE_HIKE_CRITICAL_PCT = 20; // matches lib/recurring/detect.ts

function deadline(purchase: string | null, term: { days: number; is_estimated: boolean } | null): { days: number; date: string; estimated: number } | null {
  if (purchase === null || term === null) return null;
  try { return { days: term.days, date: addDays(purchase, term.days), estimated: term.is_estimated ? 1 : 0 }; } catch { return null; }
}
async function first<T>(db: D1Database, sql: string, ...params: unknown[]): Promise<T | null> {
  return (await db.prepare(sql).bind(...params).first<T>()) ?? null;
}

interface RecurringRow {
  id: number; merchant: string | null; merchant_key: string | null; series_key: string | null;
  currency: string | null; minor_unit_exponent: number | null; purchase_date: string | null;
  total_minor: number | null; needs_review: number;
}
function eligible(r: RecurringRow): r is RecurringRow & { merchant_key: string; series_key: string; currency: string; minor_unit_exponent: number; purchase_date: string; total_minor: number } {
  return r.needs_review === 0 && r.merchant_key !== null && r.series_key !== null && r.currency !== null && r.minor_unit_exponent !== null && r.purchase_date !== null && r.total_minor !== null && r.total_minor > 0;
}
function cadence(gap: number): boolean { return (gap >= 6 && gap <= 8) || (gap >= 27 && gap <= 33) || (gap >= 88 && gap <= 94) || (gap >= 360 && gap <= 371); }
function hikeMessage(r: RecurringRow & { currency: string; minor_unit_exponent: number }, oldMinor: number): string {
  const money = (n: number) => formatMoneyCode(n, r.currency, r.minor_unit_exponent);
  const next = r.total_minor as number;
  return `${r.merchant ?? 'Recurring bill'}: ${money(oldMinor)} -> ${money(next)} (+${money(next - oldMinor)}, +${formatTenths(percentTenths(oldMinor, next))}%)`;
}
async function recurringRow(db: D1Database, id: number): Promise<RecurringRow | null> {
  return first<RecurringRow>(db, 'SELECT id, merchant, merchant_key, series_key, currency, minor_unit_exponent, purchase_date, total_minor, needs_review FROM receipts WHERE id = ?', id);
}
async function evaluateRecurring(db: D1Database, id: number): Promise<void> {
  const r = await recurringRow(db, id);
  if (r === null || !eligible(r)) return;
  const prior = await first<{ id: number; purchase_date: string; total_minor: number }>(db, `SELECT id, purchase_date, total_minor FROM receipts
    WHERE merchant_key = ? AND series_key = ? AND currency = ? AND needs_review = 0 AND total_minor > 0
      AND purchase_date < ? AND id <> ? ORDER BY purchase_date DESC, id DESC LIMIT 1`, r.merchant_key, r.series_key, r.currency, r.purchase_date, r.id);
  let recurring = false;
  let hike = false;
  let delta: number | null = null;
  if (prior !== null) {
    try { recurring = cadence(daysBetween(prior.purchase_date, r.purchase_date)); } catch { recurring = false; }
    if (recurring) { hike = isPriceHike(prior.total_minor, r.total_minor, PRICE_HIKE_THRESHOLD_PCT); delta = hike ? r.total_minor - prior.total_minor : null; }
  }
  await db.prepare('UPDATE receipts SET is_recurring = ?, price_hike_detected = ?, price_hike_delta_minor = ? WHERE id = ?').bind(recurring ? 1 : 0, hike ? 1 : 0, delta, r.id).run();
  if (hike && prior !== null) {
    const severity = isPriceHike(prior.total_minor, r.total_minor, PRICE_HIKE_CRITICAL_PCT) ? 'critical' : 'warning';
    await db.prepare(`INSERT INTO alerts (receipt_id, type, message, delta_minor, related_receipt_id, severity)
      VALUES (?, 'price_hike', ?, ?, ?, ?)
      ON CONFLICT(receipt_id, type) DO UPDATE SET message = excluded.message, delta_minor = excluded.delta_minor,
        related_receipt_id = excluded.related_receipt_id, severity = excluded.severity WHERE alerts.resolved_at IS NULL`)
      .bind(r.id, hikeMessage(r, prior.total_minor), delta, prior.id, severity).run();
  } else {
    await db.prepare("DELETE FROM alerts WHERE receipt_id = ? AND type = 'price_hike'").bind(r.id).run();
  }
}
async function detectRecurring(db: D1Database, id: number): Promise<void> {
  const r = await recurringRow(db, id);
  if (r === null || !eligible(r)) return;
  await evaluateRecurring(db, id);
  const later = await first<{ id: number }>(db, `SELECT id FROM receipts WHERE merchant_key = ? AND series_key = ? AND currency = ?
    AND needs_review = 0 AND total_minor > 0 AND purchase_date > ? ORDER BY purchase_date ASC, id ASC LIMIT 1`, r.merchant_key, r.series_key, r.currency, r.purchase_date);
  if (later !== null) await evaluateRecurring(db, later.id);
}

export async function cloudPersistReceipt(db: D1Database, validated: ValidatedReceipt, ctx: {
  sha256: string; originalFilename: string; storedPath: string; mimeType: string;
  source: 'watcher' | 'upload' | 'email' | 'seed'; sourceMeta?: unknown;
}): Promise<{ status: 'created' | 'needs_review' | 'duplicate'; receiptId: number }> {
  const existing = await cloudFindReceiptIdByHash(db, ctx.sha256);
  if (existing !== null) return { status: 'duplicate', receiptId: existing };
  const r = validated.receipt;
  const ret = deadline(r.purchase_date, r.return_window);
  const warranty = deadline(r.purchase_date, r.warranty);
  const balance = computeBalanceDelta(r) ?? 0;
  const merchant_key = r.merchant === null ? null : merchantKey(r.merchant) || null;
  const series_key = seriesKey(r.merchant, r.line_items);
  const sourceMeta = ctx.sourceMeta === undefined ? null : JSON.stringify(ctx.sourceMeta);
  let receiptId: number;
  try {
    const inserted = await db.prepare(`INSERT INTO receipts (
      file_sha256, original_filename, stored_path, mime_type, source, source_meta, merchant, purchase_date,
      currency, minor_unit_exponent, tax_minor, tip_minor, total_minor, balance_delta_minor,
      return_window_days, return_window_is_estimated, return_deadline, warranty_days, warranty_is_estimated,
      warranty_expires_on, merchant_key, series_key, extraction_method, confidence, needs_review, review_reasons
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`).bind(
      ctx.sha256, ctx.originalFilename, ctx.storedPath, ctx.mimeType, ctx.source, sourceMeta,
      r.merchant, r.purchase_date, r.currency, r.minor_unit_exponent, r.tax_minor, r.tip_minor, r.total_minor, balance,
      ret?.days ?? null, ret?.estimated ?? 0, ret?.date ?? null, warranty?.days ?? null, warranty?.estimated ?? 0, warranty?.date ?? null,
      merchant_key, series_key, r.extraction_method, r.confidence, r.needs_review ? 1 : 0, JSON.stringify(r.review_reasons),
    ).first<{ id: number }>();
    if (inserted === null) throw new Error('D1 did not return the inserted receipt id');
    receiptId = inserted.id;
  } catch (error) {
    const winner = await cloudFindReceiptIdByHash(db, ctx.sha256);
    if (winner !== null) return { status: 'duplicate', receiptId: winner };
    throw error;
  }

  try {
    const statements = r.line_items.map((item, position) => db.prepare('INSERT INTO line_items (receipt_id, position, description, quantity, amount_minor) VALUES (?, ?, ?, ?, ?)').bind(receiptId, position, item.description, item.quantity, item.amount_minor));
    if (r.needs_review) statements.push(db.prepare("INSERT INTO alerts (receipt_id, type, message, severity) VALUES (?, 'needs_review', ?, 'warning')").bind(receiptId, r.review_reasons.length > 0 ? `Needs review: ${r.review_reasons.join(', ')}` : 'Needs review'));
    if (ret) statements.push(db.prepare("INSERT INTO alerts (receipt_id, type, message, due_on) VALUES (?, 'return_window', ?, ?)").bind(receiptId, `Return window ends ${ret.date}${ret.estimated ? ' (estimated: standard 30-day policy assumed)' : ''}`, ret.date));
    if (warranty) statements.push(db.prepare("INSERT INTO alerts (receipt_id, type, message, due_on) VALUES (?, 'warranty_expiry', ?, ?)").bind(receiptId, `Warranty expires ${warranty.date}${warranty.estimated ? ' (estimated: standard 365-day warranty assumed)' : ''}`, warranty.date));
    if (statements.length > 0) await db.batch(statements);
    await detectRecurring(db, receiptId);
  } catch (error) {
    // D1 batch is transactional, but the receipt insert precedes it to obtain an id. Remove that
    // receipt (and cascaded children) if a later statement fails so a retry is not poisoned.
    await db.prepare('DELETE FROM receipts WHERE id = ?').bind(receiptId).run().catch(() => undefined);
    throw error;
  }
  return { status: r.needs_review ? 'needs_review' : 'created', receiptId };
}
