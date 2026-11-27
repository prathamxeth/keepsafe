import { parseDateOnly } from '@/lib/deadlines';
import { buildCalendar, MAX_ALARM_LEAD_DAYS, type DocumentIcsEvent, type IcsEvent } from '@/lib/ics/build';
import { documentEvents, mergeByDate, parseScope } from '@/lib/documents/calendar';
import { d1Store } from '@/lib/documents/store';
import { cloudListDeadlines, cloudReceiptExists } from '@/lib/db/cloudQueries';
import { ensureCloudDatabase } from './bootstrap';

const json = (body: unknown, status: number): Response => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const invalid = (): Response => json({ error: 'invalid_request' }, 400);
function kind(params: URLSearchParams): { wantReturn: boolean; wantWarranty: boolean } | null { const k = params.get('kind') ?? 'all'; if (k === 'return') return { wantReturn: true, wantWarranty: false }; if (k === 'warranty') return { wantReturn: false, wantWarranty: true }; if (k === 'all') return { wantReturn: true, wantWarranty: true }; return null; }
function alarm(params: URLSearchParams): number | null | undefined { const raw = params.get('alarm'); if (raw === null) return 3; if (raw === 'none') return null; if (!/^\d{1,2}$/.test(raw)) return undefined; const n = Number(raw); return n <= MAX_ALARM_LEAD_DAYS ? n : undefined; }
function validHolder(value: string | null): string | undefined { if (value === null) return undefined; if (value === 'Self' || value === 'Spouse' || value === 'Child' || value === 'Parent') return value; return /^Custom:[^\s].{0,98}$/.test(value) ? value : undefined; }
function dtstamp(value: string): string { const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(value); if (!m) throw new Error(`unexpected created_at: ${value}`); return `${m[1]}${m[2]}${m[3]}T${m[4]}${m[5]}${m[6]}Z`; }
function toEvents(rows: Awaited<ReturnType<typeof cloudListDeadlines>>, alarmDays: number | null): IcsEvent[] {
  return rows.map((r) => ({ receiptId: r.receipt_id, kind: r.kind, date: r.date, summary: `${r.kind === 'return' ? 'Return deadline' : 'Warranty expires'}: ${r.first_item && r.merchant ? `${r.first_item} (${r.merchant})` : r.first_item ?? r.merchant ?? `receipt #${r.receipt_id}`}`, description: `Receipt #${r.receipt_id}${r.merchant ? ` from ${r.merchant}` : ''}${r.purchase_date ? `, purchased ${r.purchase_date}` : ''}.`, isEstimated: r.is_estimated, dtstamp: dtstamp(r.created_at), alarmLeadDays: alarmDays }));
}
function respond(events: Array<IcsEvent | DocumentIcsEvent>, filename: string): Response {
  if (events.length === 0) return json({ error: 'no_deadline' }, 404);
  return new Response(buildCalendar(events), { status: 200, headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': `attachment; filename="${filename}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}
export async function handleCloudBulkCalendar(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams; const scope = parseScope(params); if (scope === null) return invalid();
  const k = kind(params); const a = alarm(params); if (!k || a === undefined) return invalid();
  const from = params.get('from'); if (from !== null && parseDateOnly(from) === null) return invalid();
  const db = await ensureCloudDatabase(); const today = from ?? new Date().toISOString().slice(0, 10);
  const receipts = scope === 'documents' ? [] : toEvents(await cloudListDeadlines(db, { from: today, ...k, limit: 1000 }), a);
  const holderParam = params.get('holder'); const holder = validHolder(holderParam); if (holderParam !== null && holder === undefined) return invalid();
  const docs = scope === 'receipts' ? [] : await documentEvents(d1Store(db), today, a !== null, holder);
  // Receipts alone keep their original order; a mixed feed is sorted by date.
  return respond(scope === 'receipts' ? receipts : mergeByDate(receipts, docs), scope === 'documents' ? 'papertrail-documents.ics' : 'papertrail-deadlines.ics');
}
export async function handleCloudReceiptCalendar(request: Request, idParam: string): Promise<Response> {
  if (!/^[1-9][0-9]{0,15}$/.test(idParam)) return invalid();
  const params = new URL(request.url).searchParams; const k = kind(params); const a = alarm(params); if (!k || a === undefined) return invalid();
  const db = await ensureCloudDatabase(); const id = Number(idParam); if (!Number.isSafeInteger(id) || !(await cloudReceiptExists(db, id))) return json({ error: 'not_found' }, 404);
  return respond(toEvents(await cloudListDeadlines(db, { receiptId: id, ...k, limit: 2 }), a), `papertrail-receipt-${id}.ics`);
}
