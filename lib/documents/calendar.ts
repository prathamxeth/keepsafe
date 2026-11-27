// Calendar scope shared by the local and Cloudflare handlers of /api/calendar.ics.
// A document event's text is built here from non-sensitive fields only: the document type and the
// masked identifier. The title, the holder name and every encrypted field stay out of the feed.
import type { DateOnly } from '@/lib/deadlines';
import type { DocumentIcsEvent, IcsEvent } from '@/lib/ics/build';
import { listUpcomingExpiries, type ExpiryRow } from './service';
import type { SqlStore } from './store';
import { DOC_TYPE_LABELS } from './types';

export type CalendarScope = 'all' | 'receipts' | 'documents';

/**
 * `scope=all|receipts|documents`. Absent means `receipts`, which is what this feed always returned,
 * so an existing calendar subscription keeps working. Null means the value is not recognized.
 */
export function parseScope(params: URLSearchParams): CalendarScope | null {
  const raw = params.get('scope');
  if (raw === null) return 'receipts';
  return raw === 'all' || raw === 'receipts' || raw === 'documents' ? raw : null;
}

/** SQLite's '2024-03-14T10:15:00.123Z' to the iCalendar '20240314T101500Z'. */
export function toDtstamp(createdAt: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(createdAt);
  if (!m) throw new Error(`unexpected created_at: ${createdAt}`);
  return `${m[1]}${m[2]}${m[3]}T${m[4]}${m[5]}${m[6]}Z`;
}

export function toDocumentEvent(row: ExpiryRow, withAlarms: boolean): DocumentIcsEvent {
  if (row.expires_on === null) throw new RangeError('a document without an expiry date has no event');
  const label = DOC_TYPE_LABELS[row.doc_type];
  return {
    documentId: row.id,
    date: row.expires_on,
    summary: `${label} expires${row.identifier_masked !== null ? ` (${row.identifier_masked})` : ''}`,
    description: `Personal document for ${row.holder_profile}.${row.needs_review ? ' Its details need review in PaperTrail.' : ''}`,
    dtstamp: toDtstamp(row.created_at),
    reminderDays: withAlarms ? row.reminder_days : [],
    label,
  };
}

/** Events for the documents that expire on or after `from`. `withAlarms` is false for `alarm=none`. */
export async function documentEvents(store: SqlStore, from: DateOnly, withAlarms: boolean, holder?: string): Promise<DocumentIcsEvent[]> {
  return (await listUpcomingExpiries(store, from, 1000, holder)).map((row) => toDocumentEvent(row, withAlarms));
}

const eventDate = (e: IcsEvent | DocumentIcsEvent): string => e.date;

/** Soonest first. On the same day the receipts come before the documents, each in the order given. */
export function mergeByDate(receipts: IcsEvent[], documents: DocumentIcsEvent[]): Array<IcsEvent | DocumentIcsEvent> {
  const tagged = [...receipts.map((e) => ({ e, rank: 0 })), ...documents.map((e) => ({ e, rank: 1 }))];
  return tagged
    .map((t, i) => ({ ...t, i }))
    .sort((a, b) => (eventDate(a.e) < eventDate(b.e) ? -1 : eventDate(a.e) > eventDate(b.e) ? 1 : a.rank - b.rank || a.i - b.i))
    .map((t) => t.e);
}
