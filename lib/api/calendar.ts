// Logic of the two calendar routes. It lives here because a Next.js route file may only export
// GET, runtime and similar config names. `db` and `today` are injectable for tests.
import type { Database } from 'better-sqlite3';
import { getDb } from '../db/connection';
import { listDeadlines, receiptExists, type DeadlineRow } from '../db/queries';
import { parseDateOnly } from '../deadlines';
import { buildCalendar, MAX_ALARM_LEAD_DAYS, type DocumentIcsEvent, type IcsEvent } from '../ics/build';
import { documentEvents, mergeByDate, parseScope, toDtstamp } from '../documents/calendar';
import { localStore, type SqlStore } from '../documents/store';

export const MAX_BULK_EVENTS = 1000;
const DEFAULT_ALARM_DAYS = 3;
const ID_RE = /^[1-9][0-9]{0,15}$/;
function validHolder(value: string | null): string | undefined {
  if (value === null) return undefined;
  if (value === 'Self' || value === 'Spouse' || value === 'Child' || value === 'Parent') return value;
  return /^Custom:[^\s].{0,98}$/.test(value) ? value : undefined;
}


export interface CalendarDeps {
  db?: Database;
  /** Today in UTC as 'YYYY-MM-DD'. Defaults to the system clock. */
  today?: () => string;
  /** Where personal documents are read from. Defaults to the database in `db`. */
  store?: SqlStore;
}

const json = (body: unknown, status: number): Response => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const invalid = (): Response => json({ error: 'invalid_request' }, 400);

type Parsed<T> = { ok: true; value: T } | { ok: false };

function parseKind(params: URLSearchParams): Parsed<{ wantReturn: boolean; wantWarranty: boolean }> {
  const kind = params.get('kind') ?? 'all';
  if (kind === 'return') return { ok: true, value: { wantReturn: true, wantWarranty: false } };
  if (kind === 'warranty') return { ok: true, value: { wantReturn: false, wantWarranty: true } };
  if (kind === 'all') return { ok: true, value: { wantReturn: true, wantWarranty: true } };
  return { ok: false };
}

/** `alarm` is 0 to 60 days, or `none` for no alarm. Default 3. Digits only, no sign or decimal. */
function parseAlarm(params: URLSearchParams): Parsed<number | null> {
  const raw = params.get('alarm');
  if (raw === null) return { ok: true, value: DEFAULT_ALARM_DAYS };
  if (raw === 'none') return { ok: true, value: null };
  if (!/^\d{1,2}$/.test(raw)) return { ok: false };
  const n = Number(raw);
  return n <= MAX_ALARM_LEAD_DAYS ? { ok: true, value: n } : { ok: false };
}

function toEvent(row: DeadlineRow, alarmLeadDays: number | null): IcsEvent {
  const label = row.kind === 'return' ? 'Return deadline' : 'Warranty expires';
  const what = row.first_item ?? null;
  const subject =
    what !== null && row.merchant !== null ? `${what} (${row.merchant})` : (what ?? row.merchant ?? `receipt #${row.receipt_id}`);
  const description =
    `Receipt #${row.receipt_id}` +
    (row.merchant !== null ? ` from ${row.merchant}` : '') +
    (row.purchase_date !== null ? `, purchased ${row.purchase_date}` : '') +
    '.';
  return {
    receiptId: row.receipt_id,
    kind: row.kind,
    date: row.date,
    summary: `${label}: ${subject}`,
    description,
    isEstimated: row.is_estimated,
    dtstamp: toDtstamp(row.created_at),
    alarmLeadDays,
  };
}

function calendarResponse(events: Array<IcsEvent | DocumentIcsEvent>, filename: string): Response {
  if (events.length === 0) return json({ error: 'no_deadline' }, 404);
  return new Response(buildCalendar(events), {
    status: 200,
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function icsResponse(rows: DeadlineRow[], alarm: number | null, filename: string): Response {
  return calendarResponse(rows.map((r) => toEvent(r, alarm)), filename);
}

/** GET /api/receipts/[id]/calendar.ics?kind=return|warranty|all&alarm=<0-60>|none */
export function handleReceiptCalendar(request: Request, idParam: string, deps: CalendarDeps = {}): Response {
  if (!ID_RE.test(idParam)) return invalid();
  const params = new URL(request.url).searchParams;
  const kind = parseKind(params);
  const alarm = parseAlarm(params);
  if (!kind.ok || !alarm.ok) return invalid();

  const id = Number(idParam);
  const db = deps.db ?? getDb();
  // A 16-digit id above the safe-integer range cannot be a stored id.
  if (!Number.isSafeInteger(id) || !receiptExists(db, id)) return json({ error: 'not_found' }, 404);

  const rows = listDeadlines(db, { receiptId: id, ...kind.value, limit: 2 });
  return icsResponse(rows, alarm.value, `papertrail-receipt-${id}.ics`);
}

/** GET /api/calendar.ics?kind=...&alarm=...&from=YYYY-MM-DD */
export function handleBulkCalendar(request: Request, deps: CalendarDeps = {}): Response {
  const params = new URL(request.url).searchParams;
  const kind = parseKind(params);
  const alarm = parseAlarm(params);
  if (!kind.ok || !alarm.ok) return invalid();

  const fromParam = params.get('from');
  if (fromParam !== null && parseDateOnly(fromParam) === null) return invalid();
  const from = fromParam ?? (deps.today ?? (() => new Date().toISOString().slice(0, 10)))();

  const rows = listDeadlines(deps.db ?? getDb(), { from, ...kind.value, limit: MAX_BULK_EVENTS });
  return icsResponse(rows, alarm.value, 'papertrail-deadlines.ics');
}

/**
 * GET /api/calendar.ics?scope=all|receipts|documents&kind=...&alarm=...&from=YYYY-MM-DD
 *
 * `receipts` (the default) is exactly handleBulkCalendar. `documents` and `all` add one all-day
 * event per expiring personal document, each with a VALARM for every day in its reminder schedule
 * (90, 30 and 7 days before by default). `kind` filters receipts only. `alarm=none` removes the
 * alarms from every event, documents included; a number sets the receipt alarm and leaves the
 * document schedule alone.
 */
export async function handleScopedCalendar(request: Request, deps: CalendarDeps = {}): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const scope = parseScope(params);
  if (scope === null) return invalid();
  if (scope === 'receipts') return handleBulkCalendar(request, deps);

  const kind = parseKind(params);
  const alarm = parseAlarm(params);
  if (!kind.ok || !alarm.ok) return invalid();
  const fromParam = params.get('from');
  if (fromParam !== null && parseDateOnly(fromParam) === null) return invalid();
  const from = fromParam ?? (deps.today ?? (() => new Date().toISOString().slice(0, 10)))();

  const db = deps.db ?? getDb();
  const receiptEvents = scope === 'all' ? listDeadlines(db, { from, ...kind.value, limit: MAX_BULK_EVENTS }).map((r) => toEvent(r, alarm.value)) : [];
  const holderParam = params.get('holder');
  const holder = validHolder(holderParam);
  if (holderParam !== null && holder === undefined) return invalid();
  const docs = await documentEvents(deps.store ?? localStore(db), from, alarm.value !== null, holder);
  return calendarResponse(mergeByDate(receiptEvents, docs), scope === 'documents' ? 'papertrail-documents.ics' : 'papertrail-deadlines.ics');
}
