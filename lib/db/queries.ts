import type { Database } from 'better-sqlite3';
import { parseDateOnly } from '../deadlines';
import { REVIEW_REASONS } from '../extraction/schema';
import type { ReviewReason } from '../extraction/types';

/** Fast-path dedup lookup (AC 1.2). Returns the receipt id for a content hash, or null. */
export function findReceiptIdByHash(db: Database, sha: string): number | null {
  const row = db.prepare('SELECT id FROM receipts WHERE file_sha256 = ?').get(sha) as
    | { id: number }
    | undefined;
  return row ? row.id : null;
}

// ---------------------------------------------------------------------------
// Calendar reads (Wave 4). User-controlled values reach SQLite only as bound parameters.
// ---------------------------------------------------------------------------
export type CalendarKind = 'return' | 'warranty';

export interface DeadlineRow {
  receipt_id: number;
  kind: CalendarKind;
  /** The deadline, 'YYYY-MM-DD'. */
  date: string;
  is_estimated: boolean;
  merchant: string | null;
  purchase_date: string | null;
  created_at: string;
  /** Description of the first line item, or null when the receipt has none. */
  first_item: string | null;
}

export function receiptExists(db: Database, id: number): boolean {
  return db.prepare('SELECT 1 FROM receipts WHERE id = ?').get(id) !== undefined;
}

export interface DeadlineFilter {
  /** Only this receipt. */
  receiptId?: number;
  /** Only deadlines on or after this 'YYYY-MM-DD'. */
  from?: string;
  wantReturn: boolean;
  wantWarranty: boolean;
  limit: number;
}

/** Non-null deadlines in date order (then receipt id, then kind), at most `limit`. */
export function listDeadlines(db: Database, f: DeadlineFilter): DeadlineRow[] {
  const select = (kind: CalendarKind, dateCol: string, estCol: string, want: string): string => `
    SELECT r.id AS receipt_id, '${kind}' AS kind, r.${dateCol} AS date, r.${estCol} AS is_estimated,
           r.merchant, r.purchase_date, r.created_at,
           (SELECT li.description FROM line_items li WHERE li.receipt_id = r.id ORDER BY li.position LIMIT 1) AS first_item
    FROM receipts r
    WHERE ${want} = 1 AND r.${dateCol} IS NOT NULL
      AND (@receiptId IS NULL OR r.id = @receiptId)
      AND (@from IS NULL OR r.${dateCol} >= @from)`;
  const rows = db
    .prepare(
      `${select('return', 'return_deadline', 'return_window_is_estimated', '@wantReturn')}
       UNION ALL
       ${select('warranty', 'warranty_expires_on', 'warranty_is_estimated', '@wantWarranty')}
       ORDER BY date, receipt_id, kind
       LIMIT @limit`,
    )
    .all({
      receiptId: f.receiptId ?? null,
      from: f.from ?? null,
      wantReturn: f.wantReturn ? 1 : 0,
      wantWarranty: f.wantWarranty ? 1 : 0,
      limit: f.limit,
    }) as (Omit<DeadlineRow, 'is_estimated'> & { is_estimated: number })[];
  return rows.map((r) => ({ ...r, is_estimated: r.is_estimated === 1 }));
}

// ---------------------------------------------------------------------------
// Dashboard and receipt detail reads (Wave 6). Server components call these directly: receipt
// data reaches the browser only as component props, never as a JSON API. SQLite's 0/1 flags are
// mapped to booleans and review_reasons is parsed. No value is reformatted or rounded.
// ---------------------------------------------------------------------------
export type AlertType = 'price_hike' | 'return_window' | 'warranty_expiry' | 'needs_review';
export type AlertSeverity = 'info' | 'warning' | 'critical';
export type ReceiptSource = 'watcher' | 'upload' | 'email' | 'seed';

export interface ReceiptRow {
  id: number;
  merchant: string | null;
  purchase_date: string | null;
  currency: string | null;
  minor_unit_exponent: number | null;
  total_minor: number | null;
  needs_review: boolean;
  review_reasons: ReviewReason[];
  return_deadline: string | null;
  return_window_is_estimated: boolean;
  warranty_expires_on: string | null;
  warranty_is_estimated: boolean;
  is_recurring: boolean;
  price_hike_detected: boolean;
  price_hike_delta_minor: number | null;
  source: ReceiptSource;
  created_at: string;
}

export interface ReceiptListItem extends ReceiptRow {
  /** Description of the first line item, or null when the receipt has none. */
  first_item: string | null;
  item_count: number;
}

export interface LineItemRow {
  position: number;
  description: string;
  quantity: number;
  amount_minor: number;
}

export interface AlertRow {
  id: number;
  receipt_id: number;
  type: AlertType;
  severity: AlertSeverity;
  message: string;
  delta_minor: number | null;
  /** The prior receipt, for a price hike. */
  related_receipt_id: number | null;
  due_on: string | null;
  resolved_at: string | null;
  created_at: string;
}

export interface ReceiptDetail extends ReceiptRow {
  tax_minor: number | null;
  tip_minor: number | null;
  balance_delta_minor: number;
  return_window_days: number | null;
  warranty_days: number | null;
  extraction_method: 'deterministic' | 'ocr' | 'vision';
  confidence: number;
  original_filename: string;
  mime_type: string;
  line_items: LineItemRow[];
  /** Every alert of the receipt, open and resolved, in creation order. */
  alerts: AlertRow[];
}

export interface OpenAlertRow extends AlertRow {
  merchant: string | null;
  currency: string | null;
  minor_unit_exponent: number | null;
  /** Description of the receipt's first line item. */
  first_item: string | null;
  /** The receipt's review reasons, which a needs_review alert is about. */
  review_reasons: ReviewReason[];
  /** For a return_window or warranty_expiry alert, whether that deadline is an estimate. */
  is_estimated: boolean;
}

const KNOWN_REASONS: ReadonlySet<string> = new Set(REVIEW_REASONS);

/** review_reasons is a JSON array written by persistReceipt. Anything unexpected is dropped. */
function parseReasons(json: string): ReviewReason[] {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value.filter((r): r is ReviewReason => typeof r === 'string' && KNOWN_REASONS.has(r)) : [];
  } catch {
    return [];
  }
}

const RECEIPT_COLUMNS = `
  r.id, r.merchant, r.purchase_date, r.currency, r.minor_unit_exponent, r.total_minor,
  r.needs_review, r.review_reasons, r.return_deadline, r.return_window_is_estimated,
  r.warranty_expires_on, r.warranty_is_estimated, r.is_recurring, r.price_hike_detected,
  r.price_hike_delta_minor, r.source, r.created_at`;

type Flag = 0 | 1;
type RawReceipt = Omit<
  ReceiptRow,
  'needs_review' | 'review_reasons' | 'return_window_is_estimated' | 'warranty_is_estimated' | 'is_recurring' | 'price_hike_detected'
> & {
  needs_review: Flag;
  review_reasons: string;
  return_window_is_estimated: Flag;
  warranty_is_estimated: Flag;
  is_recurring: Flag;
  price_hike_detected: Flag;
};

function toReceiptRow<T extends RawReceipt>(raw: T): Omit<T, keyof RawReceipt> & ReceiptRow {
  return {
    ...raw,
    needs_review: raw.needs_review === 1,
    review_reasons: parseReasons(raw.review_reasons),
    return_window_is_estimated: raw.return_window_is_estimated === 1,
    warranty_is_estimated: raw.warranty_is_estimated === 1,
    is_recurring: raw.is_recurring === 1,
    price_hike_detected: raw.price_hike_detected === 1,
  };
}

function assertLimit(limit: number, max: number): void {
  if (!Number.isInteger(limit) || limit < 1 || limit > max) {
    throw new RangeError(`limit must be an integer from 1 to ${max}, got ${limit}`);
  }
}

export const MAX_LIST_LIMIT = 1000;

/** The dashboard grid, most recently added first, so a new drop appears at the top. */
export function listReceipts(db: Database, options: { limit?: number } = {}): ReceiptListItem[] {
  const limit = options.limit ?? 200;
  assertLimit(limit, MAX_LIST_LIMIT);
  const rows = db
    .prepare(
      `SELECT ${RECEIPT_COLUMNS},
         (SELECT li.description FROM line_items li WHERE li.receipt_id = r.id ORDER BY li.position LIMIT 1) AS first_item,
         (SELECT COUNT(*) FROM line_items li WHERE li.receipt_id = r.id) AS item_count
       FROM receipts r
       ORDER BY r.id DESC
       LIMIT ?`,
    )
    .all(limit) as (RawReceipt & { first_item: string | null; item_count: number })[];
  return rows.map(toReceiptRow);
}

/** One receipt with its line items and alerts, or null for an unknown or invalid id. */
export function getReceiptWithItems(db: Database, id: number): ReceiptDetail | null {
  if (!Number.isSafeInteger(id) || id < 1) return null;
  const raw = db
    .prepare(
      `SELECT ${RECEIPT_COLUMNS}, r.tax_minor, r.tip_minor, r.balance_delta_minor, r.return_window_days,
              r.warranty_days, r.extraction_method, r.confidence, r.original_filename, r.mime_type
       FROM receipts r WHERE r.id = ?`,
    )
    .get(id) as
    | (RawReceipt &
        Pick<
          ReceiptDetail,
          'tax_minor' | 'tip_minor' | 'balance_delta_minor' | 'return_window_days' | 'warranty_days' | 'extraction_method' | 'confidence' | 'original_filename' | 'mime_type'
        >)
    | undefined;
  if (raw === undefined) return null;
  const line_items = db
    .prepare('SELECT position, description, quantity, amount_minor FROM line_items WHERE receipt_id = ? ORDER BY position')
    .all(id) as LineItemRow[];
  const alerts = db
    .prepare(
      `SELECT id, receipt_id, type, severity, message, delta_minor, related_receipt_id, due_on, resolved_at, created_at
       FROM alerts WHERE receipt_id = ? ORDER BY id`,
    )
    .all(id) as AlertRow[];
  return { ...toReceiptRow(raw), line_items, alerts };
}

export interface OpenAlertOptions {
  /**
   * When set, return-window and warranty alerts due before this 'YYYY-MM-DD' are left out, because
   * those deadlines have passed. Price-hike and review alerts are kept whatever their age.
   */
  deadlinesFrom?: string;
  limit?: number;
}

/**
 * Unresolved alerts for the alerts panel: critical first, then warning, then info; within a
 * severity the soonest deadline first, then the newest alert.
 */
export function listOpenAlerts(db: Database, options: OpenAlertOptions = {}): OpenAlertRow[] {
  const limit = options.limit ?? 100;
  assertLimit(limit, MAX_LIST_LIMIT);
  const from = options.deadlinesFrom ?? null;
  if (from !== null && parseDateOnly(from) === null) {
    throw new RangeError(`deadlinesFrom must be a real YYYY-MM-DD date, got ${from}`);
  }
  const rows = db
    .prepare(
      `SELECT a.id, a.receipt_id, a.type, a.severity, a.message, a.delta_minor, a.related_receipt_id,
              a.due_on, a.resolved_at, a.created_at, r.merchant, r.currency, r.minor_unit_exponent,
              r.review_reasons,
              CASE a.type WHEN 'return_window' THEN r.return_window_is_estimated
                          WHEN 'warranty_expiry' THEN r.warranty_is_estimated
                          ELSE 0 END AS is_estimated,
              (SELECT li.description FROM line_items li WHERE li.receipt_id = r.id ORDER BY li.position LIMIT 1) AS first_item
       FROM alerts a JOIN receipts r ON r.id = a.receipt_id
       WHERE a.resolved_at IS NULL
         AND (@from IS NULL OR a.type NOT IN ('return_window', 'warranty_expiry') OR a.due_on >= @from)
       ORDER BY CASE a.severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END,
                a.due_on IS NULL, a.due_on, a.id DESC
       LIMIT @limit`,
    )
    .all({ from, limit }) as (Omit<OpenAlertRow, 'review_reasons' | 'is_estimated'> & { review_reasons: string; is_estimated: Flag })[];
  return rows.map((row) => ({ ...row, review_reasons: parseReasons(row.review_reasons), is_estimated: row.is_estimated === 1 }));
}

export interface VaultSummary {
  receipts: number;
  needs_review: number;
  open_price_hikes: number;
  /** Open return-window and warranty alerts due on or after `today`. */
  upcoming_deadlines: number;
  /** The soonest of those deadlines, or null. */
  next_deadline: string | null;
}

/** Counts for the dashboard summary. `today` is a 'YYYY-MM-DD' date (UTC). */
export function getVaultSummary(db: Database, today: string): VaultSummary {
  if (parseDateOnly(today) === null) throw new RangeError(`today must be a real YYYY-MM-DD date, got ${today}`);
  return db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM receipts) AS receipts,
              (SELECT COUNT(*) FROM receipts WHERE needs_review = 1) AS needs_review,
              (SELECT COUNT(*) FROM alerts WHERE resolved_at IS NULL AND type = 'price_hike') AS open_price_hikes,
              (SELECT COUNT(*) FROM alerts WHERE resolved_at IS NULL
                 AND type IN ('return_window', 'warranty_expiry') AND due_on >= @today) AS upcoming_deadlines,
              (SELECT MIN(due_on) FROM alerts WHERE resolved_at IS NULL
                 AND type IN ('return_window', 'warranty_expiry') AND due_on >= @today) AS next_deadline`,
    )
    .get({ today }) as VaultSummary;
}

/**
 * An opaque change marker for live refresh: the row count and largest id of `receipts` and
 * `alerts`. Ids are AUTOINCREMENT, so they are never reused: any insert or delete changes it.
 */
export function getVaultVersion(db: Database): string {
  const v = db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM receipts) AS rc, (SELECT COALESCE(MAX(id), 0) FROM receipts) AS rm,
              (SELECT COUNT(*) FROM alerts) AS ac, (SELECT COALESCE(MAX(id), 0) FROM alerts) AS am`,
    )
    .get() as { rc: number; rm: number; ac: number; am: number };
  return `${v.rc}.${v.rm}.${v.ac}.${v.am}`;
}
