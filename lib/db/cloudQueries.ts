// Async D1 equivalents of lib/db/queries.ts. The local SQLite implementation remains synchronous;
// Cloudflare route/page branches call these explicitly. Every value is a D1 positional binding.
import type { Intent, ParsedFilter } from '@/lib/ask/parseQuestion';
import type { RetrievedReceipt, Retrieval } from '@/lib/ask/retrieve';
import { parseDateOnly } from '@/lib/deadlines';
import { REVIEW_REASONS } from '@/lib/extraction/schema';
import type { ReviewReason } from '@/lib/extraction/types';
import type { D1Database } from './driver';
import type {
  AlertRow,
  CalendarKind,
  DeadlineFilter,
  DeadlineRow,
  OpenAlertOptions,
  OpenAlertRow,
  ReceiptDetail,
  ReceiptListItem,
  ReceiptRow,
  VaultSummary,
} from './queries';

async function all<T>(db: D1Database, sql: string, ...params: unknown[]): Promise<T[]> {
  return (await db.prepare(sql).bind(...params).all<T>()).results;
}
async function first<T>(db: D1Database, sql: string, ...params: unknown[]): Promise<T | null> {
  return (await db.prepare(sql).bind(...params).first<T>()) ?? null;
}

const KNOWN_REASONS = new Set<string>(REVIEW_REASONS);
function parseReasons(value: string | null | undefined): ReviewReason[] {
  try {
    const parsed: unknown = JSON.parse(value ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((v): v is ReviewReason => typeof v === 'string' && KNOWN_REASONS.has(v)) : [];
  } catch {
    return [];
  }
}

type RawReceipt = Omit<ReceiptRow, 'needs_review' | 'review_reasons' | 'return_window_is_estimated' | 'warranty_is_estimated' | 'is_recurring' | 'price_hike_detected'> & {
  needs_review: number;
  review_reasons: string;
  return_window_is_estimated: number;
  warranty_is_estimated: number;
  is_recurring: number;
  price_hike_detected: number;
};
function receipt(row: RawReceipt): ReceiptRow {
  return {
    ...row,
    needs_review: row.needs_review === 1,
    review_reasons: parseReasons(row.review_reasons),
    return_window_is_estimated: row.return_window_is_estimated === 1,
    warranty_is_estimated: row.warranty_is_estimated === 1,
    is_recurring: row.is_recurring === 1,
    price_hike_detected: row.price_hike_detected === 1,
  };
}

const RECEIPT_COLUMNS = `r.id, r.merchant, r.purchase_date, r.currency, r.minor_unit_exponent, r.total_minor,
  r.needs_review, r.review_reasons, r.return_deadline, r.return_window_is_estimated,
  r.warranty_expires_on, r.warranty_is_estimated, r.is_recurring, r.price_hike_detected,
  r.price_hike_delta_minor, r.source, r.created_at`;

export async function cloudFindReceiptIdByHash(db: D1Database, sha: string): Promise<number | null> {
  return (await first<{ id: number }>(db, 'SELECT id FROM receipts WHERE file_sha256 = ?', sha))?.id ?? null;
}
export async function cloudReceiptExists(db: D1Database, id: number): Promise<boolean> {
  return (await first<{ ok: number }>(db, 'SELECT 1 AS ok FROM receipts WHERE id = ?', id)) !== null;
}

export async function cloudListReceipts(db: D1Database, limit = 200): Promise<ReceiptListItem[]> {
  const raw = await all<RawReceipt & { first_item: string | null; item_count: number }>(
    db,
    `SELECT ${RECEIPT_COLUMNS},
      (SELECT li.description FROM line_items li WHERE li.receipt_id = r.id ORDER BY li.position LIMIT 1) AS first_item,
      (SELECT COUNT(*) FROM line_items li WHERE li.receipt_id = r.id) AS item_count
     FROM receipts r ORDER BY r.id DESC LIMIT ?`,
    limit,
  );
  return raw.map((r) => ({ ...receipt(r), first_item: r.first_item, item_count: r.item_count }));
}

export async function cloudGetReceiptWithItems(db: D1Database, id: number): Promise<ReceiptDetail | null> {
  if (!Number.isSafeInteger(id) || id < 1) return null;
  const raw = await first<RawReceipt & Pick<ReceiptDetail, 'tax_minor' | 'tip_minor' | 'balance_delta_minor' | 'return_window_days' | 'warranty_days' | 'extraction_method' | 'confidence' | 'original_filename' | 'mime_type'>>(
    db,
    `SELECT ${RECEIPT_COLUMNS}, r.tax_minor, r.tip_minor, r.balance_delta_minor, r.return_window_days,
      r.warranty_days, r.extraction_method, r.confidence, r.original_filename, r.mime_type
     FROM receipts r WHERE r.id = ?`,
    id,
  );
  if (raw === null) return null;
  const line_items = await all<ReceiptDetail['line_items'][number]>(db, 'SELECT position, description, quantity, amount_minor FROM line_items WHERE receipt_id = ? ORDER BY position', id);
  const alerts = await all<AlertRow>(db, 'SELECT id, receipt_id, type, severity, message, delta_minor, related_receipt_id, due_on, resolved_at, created_at FROM alerts WHERE receipt_id = ? ORDER BY id', id);
  return { ...receipt(raw), tax_minor: raw.tax_minor, tip_minor: raw.tip_minor, balance_delta_minor: raw.balance_delta_minor, return_window_days: raw.return_window_days, warranty_days: raw.warranty_days, extraction_method: raw.extraction_method, confidence: raw.confidence, original_filename: raw.original_filename, mime_type: raw.mime_type, line_items, alerts };
}

type RawOpenAlert = Omit<OpenAlertRow, 'review_reasons' | 'is_estimated'> & { review_reasons: string; is_estimated: number };
export async function cloudListOpenAlerts(db: D1Database, options: OpenAlertOptions = {}): Promise<OpenAlertRow[]> {
  const limit = options.limit ?? 100;
  const from = options.deadlinesFrom ?? null;
  if (from !== null && parseDateOnly(from) === null) throw new RangeError(`deadlinesFrom must be a real YYYY-MM-DD date, got ${from}`);
  const raw = await all<RawOpenAlert>(
    db,
    `SELECT a.id, a.receipt_id, a.type, a.severity, a.message, a.delta_minor, a.related_receipt_id,
      a.due_on, a.resolved_at, a.created_at, r.merchant, r.currency, r.minor_unit_exponent,
      r.review_reasons,
      CASE a.type WHEN 'return_window' THEN r.return_window_is_estimated
                  WHEN 'warranty_expiry' THEN r.warranty_is_estimated ELSE 0 END AS is_estimated,
      (SELECT li.description FROM line_items li WHERE li.receipt_id = r.id ORDER BY li.position LIMIT 1) AS first_item
     FROM alerts a JOIN receipts r ON r.id = a.receipt_id
     WHERE a.resolved_at IS NULL
       AND (? IS NULL OR a.type NOT IN ('return_window', 'warranty_expiry') OR a.due_on >= ?)
     ORDER BY CASE a.severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END,
              a.due_on IS NULL, a.due_on, a.id DESC LIMIT ?`,
    from,
    from,
    limit,
  );
  return raw.map((r) => ({ ...r, review_reasons: parseReasons(r.review_reasons), is_estimated: r.is_estimated === 1 }));
}

export async function cloudVaultSummary(db: D1Database, today: string): Promise<VaultSummary> {
  if (parseDateOnly(today) === null) throw new RangeError(`today must be a real YYYY-MM-DD date, got ${today}`);
  const summary = await first<VaultSummary>(
    db,
    `SELECT (SELECT COUNT(*) FROM receipts) AS receipts,
      (SELECT COUNT(*) FROM receipts WHERE needs_review = 1) AS needs_review,
      (SELECT COUNT(*) FROM alerts WHERE resolved_at IS NULL AND type = 'price_hike') AS open_price_hikes,
      (SELECT COUNT(*) FROM alerts WHERE resolved_at IS NULL AND type IN ('return_window', 'warranty_expiry') AND due_on >= ?) AS upcoming_deadlines,
      (SELECT MIN(due_on) FROM alerts WHERE resolved_at IS NULL AND type IN ('return_window', 'warranty_expiry') AND due_on >= ?) AS next_deadline`,
    today,
    today,
  );
  if (summary === null) throw new Error('D1 did not return a vault summary');
  return summary;
}
export async function cloudVaultVersion(db: D1Database): Promise<string> {
  const v = await first<{ rc: number; rm: number; ac: number; am: number }>(
    db,
    `SELECT (SELECT COUNT(*) FROM receipts) AS rc, (SELECT COALESCE(MAX(id), 0) FROM receipts) AS rm,
      (SELECT COUNT(*) FROM alerts) AS ac, (SELECT COALESCE(MAX(id), 0) FROM alerts) AS am`,
  );
  return `${v?.rc ?? 0}.${v?.rm ?? 0}.${v?.ac ?? 0}.${v?.am ?? 0}`;
}

export async function cloudListDeadlines(db: D1Database, f: DeadlineFilter): Promise<DeadlineRow[]> {
  const selects: string[] = [];
  const params: unknown[] = [];
  const add = (kind: CalendarKind, dateColumn: string, estimateColumn: string, wanted: boolean) => {
    if (!wanted) return;
    selects.push(`SELECT r.id AS receipt_id, '${kind}' AS kind, r.${dateColumn} AS date, r.${estimateColumn} AS is_estimated,
      r.merchant, r.purchase_date, r.created_at,
      (SELECT li.description FROM line_items li WHERE li.receipt_id = r.id ORDER BY li.position LIMIT 1) AS first_item
      FROM receipts r WHERE r.${dateColumn} IS NOT NULL AND (? IS NULL OR r.id = ?) AND (? IS NULL OR r.${dateColumn} >= ?)`);
    params.push(f.receiptId ?? null, f.receiptId ?? null, f.from ?? null, f.from ?? null);
  };
  add('return', 'return_deadline', 'return_window_is_estimated', f.wantReturn);
  add('warranty', 'warranty_expires_on', 'warranty_is_estimated', f.wantWarranty);
  if (selects.length === 0) return [];
  const raw = await all<Omit<DeadlineRow, 'is_estimated'> & { is_estimated: number }>(db, `${selects.join(' UNION ALL ')} ORDER BY date, receipt_id, kind LIMIT ?`, ...params, f.limit);
  return raw.map((r) => ({ ...r, is_estimated: r.is_estimated === 1 }));
}

// Ask retrieval. This is the positional-bind equivalent of lib/ask/retrieve.ts.
const DATE_COLUMN: Readonly<Record<Intent, string>> = {
  warranty_expiry: 'r.warranty_expires_on', return_deadline: 'r.return_deadline', total_spent: 'r.purchase_date', price_hike: 'r.purchase_date', find: 'r.purchase_date',
};
function escapeLike(value: string): string { return value.replace(/[\\%_]/g, (c) => `\\${c}`); }
type Bound = { inclusive: boolean; e0: number | null; e2: number | null; e3: number | null };
function amountClause(side: 'min' | 'max', bound: Bound, params: unknown[]): string {
  params.push(bound.e0, bound.e2, bound.e3);
  const op = side === 'min' ? (bound.inclusive ? '>=' : '>') : bound.inclusive ? '<=' : '<';
  return `r.total_minor ${op} CASE r.minor_unit_exponent WHEN 0 THEN ? WHEN 2 THEN ? WHEN 3 THEN ? END`;
}
function askWhere(filter: ParsedFilter, count: 'all' | 'counted' | 'review'): { where: string; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filter.intent === 'warranty_expiry') clauses.push('r.warranty_expires_on IS NOT NULL');
  if (filter.intent === 'return_deadline') clauses.push('r.return_deadline IS NOT NULL');
  if (filter.intent === 'price_hike') clauses.push('r.price_hike_detected = 1');
  if (filter.intent === 'total_spent') {
    clauses.push('r.total_minor IS NOT NULL');
    if (count === 'counted') clauses.push('r.needs_review = 0');
    if (count === 'review') clauses.push('r.needs_review = 1');
  }
  if (filter.dateRange) { clauses.push(`${DATE_COLUMN[filter.intent]} BETWEEN ? AND ?`); params.push(filter.dateRange.from, filter.dateRange.to); }
  if (filter.amount.min) clauses.push(amountClause('min', filter.amount.min, params));
  if (filter.amount.max) clauses.push(amountClause('max', filter.amount.max, params));
  for (const keyword of filter.keywords) {
    const alternatives: string[] = [];
    for (const variant of keyword.variants) {
      const pattern = `%${escapeLike(variant)}%`;
      // D1 positional bindings do not reuse a value: bind it for merchant_key and line_items.
      params.push(pattern, pattern);
      alternatives.push(`(r.merchant_key LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM line_items li WHERE li.receipt_id = r.id AND lower(li.description) LIKE ? ESCAPE '\\'))`);
    }
    clauses.push(`(${alternatives.join(' OR ')})`);
  }
  return { where: clauses.length === 0 ? '1 = 1' : clauses.join(' AND '), params };
}
type RawRetrieved = Omit<RetrievedReceipt, 'needs_review' | 'return_window_is_estimated' | 'warranty_is_estimated' | 'price_hike_detected'> & {
  needs_review: number; return_window_is_estimated: number; warranty_is_estimated: number; price_hike_detected: number;
};
function retrieved(r: RawRetrieved): RetrievedReceipt {
  return { ...r, needs_review: r.needs_review === 1, return_window_is_estimated: r.return_window_is_estimated === 1, warranty_is_estimated: r.warranty_is_estimated === 1, price_hike_detected: r.price_hike_detected === 1 };
}
const ASK_COLUMNS = `r.id, r.merchant, r.purchase_date, r.currency, r.minor_unit_exponent, r.total_minor, r.needs_review,
  r.return_deadline, r.return_window_is_estimated, r.warranty_expires_on, r.warranty_is_estimated,
  r.price_hike_detected, r.price_hike_delta_minor,
  (SELECT li.description FROM line_items li WHERE li.receipt_id = r.id ORDER BY li.position LIMIT 1) AS first_item`;
export async function cloudRetrieveReceipts(db: D1Database, filter: ParsedFilter): Promise<Retrieval> {
  const aggregate = filter.intent === 'total_spent';
  const limit = aggregate ? 500 : 20;
  const selected = askWhere(filter, aggregate ? 'counted' : 'all');
  const rows = await all<RawRetrieved>(db, `SELECT ${ASK_COLUMNS} FROM receipts r WHERE ${selected.where} ORDER BY r.purchase_date DESC, r.id DESC LIMIT ?`, ...selected.params, limit + 1);
  let excludedForReview = 0;
  if (aggregate) {
    const review = askWhere(filter, 'review');
    excludedForReview = (await first<{ n: number }>(db, `SELECT COUNT(*) AS n FROM receipts r WHERE ${review.where}`, ...review.params))?.n ?? 0;
  }
  return { rows: rows.slice(0, limit).map(retrieved), truncated: rows.length > limit, excludedForReview };
}
