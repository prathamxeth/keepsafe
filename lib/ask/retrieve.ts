// Stage 2 of Ask My Drawer: read matching receipts from SQLite.
//
// Prepared statements only. User text reaches the database exclusively as bound parameters.
// The SQL fragments appended to WHERE come from a closed set of constants chosen by the parsed
// filter, and the parameter names are generated here from loop indexes, never from the question.
// LIKE patterns escape %, _ and the escape character itself.
import type { Database } from 'better-sqlite3';
import type { AmountBound, Intent, ParsedFilter } from './parseQuestion';

export const LIST_LIMIT = 20;
/** `total_spent` cites every receipt it sums, so the cap is high. Past it the answer says so. */
export const AGGREGATE_LIMIT = 500;

export interface RetrievedReceipt {
  id: number;
  merchant: string | null;
  purchase_date: string | null;
  currency: string | null;
  minor_unit_exponent: number | null;
  total_minor: number | null;
  needs_review: boolean;
  return_deadline: string | null;
  return_window_is_estimated: boolean;
  warranty_expires_on: string | null;
  warranty_is_estimated: boolean;
  price_hike_detected: boolean;
  price_hike_delta_minor: number | null;
  /** Description of the first line item. */
  first_item: string | null;
}

export interface Retrieval {
  rows: RetrievedReceipt[];
  /** More rows matched than the limit allows, so the list is cut. */
  truncated: boolean;
  /** `total_spent` only: matching receipts that need review and so are not counted. */
  excludedForReview: number;
}

/** The column the date range applies to, by intent. */
const DATE_COLUMN: Readonly<Record<Intent, string>> = {
  warranty_expiry: 'r.warranty_expires_on',
  return_deadline: 'r.return_deadline',
  total_spent: 'r.purchase_date',
  price_hike: 'r.purchase_date',
  find: 'r.purchase_date',
};

/** Escapes a value for use inside LIKE ... ESCAPE '\'. */
export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

type Params = Record<string, string | number | null>;

function amountClause(side: 'min' | 'max', b: AmountBound, params: Params): string {
  const op = side === 'min' ? (b.inclusive ? '>=' : '>') : b.inclusive ? '<=' : '<';
  params[`${side}0`] = b.e0;
  params[`${side}2`] = b.e2;
  params[`${side}3`] = b.e3;
  // An exponent with no bound (or an exponent other than 0, 2, 3) gives NULL, so the row is excluded.
  return `r.total_minor ${op} CASE r.minor_unit_exponent WHEN 0 THEN @${side}0 WHEN 2 THEN @${side}2 WHEN 3 THEN @${side}3 END`;
}

function buildWhere(f: ParsedFilter, countOnly: 'all' | 'counted' | 'review'): { where: string; params: Params } {
  const clauses: string[] = [];
  const params: Params = {};

  if (f.intent === 'warranty_expiry') clauses.push('r.warranty_expires_on IS NOT NULL');
  if (f.intent === 'return_deadline') clauses.push('r.return_deadline IS NOT NULL');
  if (f.intent === 'price_hike') clauses.push('r.price_hike_detected = 1');
  if (f.intent === 'total_spent') {
    clauses.push('r.total_minor IS NOT NULL');
    if (countOnly === 'counted') clauses.push('r.needs_review = 0');
    if (countOnly === 'review') clauses.push('r.needs_review = 1');
  }

  if (f.dateRange) {
    clauses.push(`${DATE_COLUMN[f.intent]} BETWEEN @dateFrom AND @dateTo`);
    params.dateFrom = f.dateRange.from;
    params.dateTo = f.dateRange.to;
  }
  if (f.amount.min) clauses.push(amountClause('min', f.amount.min, params));
  if (f.amount.max) clauses.push(amountClause('max', f.amount.max, params));

  // Every keyword must match the merchant key or some line item description (AND across keywords,
  // OR across a keyword's variants).
  f.keywords.forEach((k, i) => {
    const parts = k.variants.map((v, j) => {
      const name = `kw${i}_${j}`;
      params[name] = `%${escapeLike(v)}%`;
      return `r.merchant_key LIKE @${name} ESCAPE '\\'
              OR EXISTS (SELECT 1 FROM line_items li WHERE li.receipt_id = r.id AND lower(li.description) LIKE @${name} ESCAPE '\\')`;
    });
    clauses.push(`(${parts.join(' OR ')})`);
  });

  return { where: clauses.length === 0 ? '1 = 1' : clauses.join(' AND '), params };
}

const SELECT_COLUMNS = `
  r.id, r.merchant, r.purchase_date, r.currency, r.minor_unit_exponent, r.total_minor, r.needs_review,
  r.return_deadline, r.return_window_is_estimated, r.warranty_expires_on, r.warranty_is_estimated,
  r.price_hike_detected, r.price_hike_delta_minor,
  (SELECT li.description FROM line_items li WHERE li.receipt_id = r.id ORDER BY li.position LIMIT 1) AS first_item`;

interface RawRow {
  id: number;
  merchant: string | null;
  purchase_date: string | null;
  currency: string | null;
  minor_unit_exponent: number | null;
  total_minor: number | null;
  needs_review: number;
  return_deadline: string | null;
  return_window_is_estimated: number;
  warranty_expires_on: string | null;
  warranty_is_estimated: number;
  price_hike_detected: number;
  price_hike_delta_minor: number | null;
  first_item: string | null;
}

function toRow(r: RawRow): RetrievedReceipt {
  return {
    ...r,
    needs_review: r.needs_review === 1,
    return_window_is_estimated: r.return_window_is_estimated === 1,
    warranty_is_estimated: r.warranty_is_estimated === 1,
    price_hike_detected: r.price_hike_detected === 1,
  };
}

/**
 * Receipts that match the filter, newest purchase first. `total_spent` returns only the rows that
 * count towards a sum (a readable total, no review flag) with a high cap, and says how many
 * matching receipts it left out for review. Other intents return at most LIST_LIMIT rows.
 */
export function retrieveReceipts(db: Database, f: ParsedFilter): Retrieval {
  const aggregate = f.intent === 'total_spent';
  const limit = aggregate ? AGGREGATE_LIMIT : LIST_LIMIT;
  const { where, params } = buildWhere(f, aggregate ? 'counted' : 'all');
  const raw = db
    .prepare(`SELECT ${SELECT_COLUMNS} FROM receipts r WHERE ${where} ORDER BY r.purchase_date DESC, r.id DESC LIMIT @limit`)
    .all({ ...params, limit: limit + 1 }) as RawRow[];
  let excludedForReview = 0;
  if (aggregate) {
    const review = buildWhere(f, 'review');
    excludedForReview = (db.prepare(`SELECT COUNT(*) AS n FROM receipts r WHERE ${review.where}`).get(review.params) as { n: number }).n;
  }
  return { rows: raw.slice(0, limit).map(toRow), truncated: raw.length > limit, excludedForReview };
}
