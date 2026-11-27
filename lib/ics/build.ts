// .ics generator (RFC 5545). Pure: no clock. DTSTAMP is passed in, so the output for one
// receipt is byte-identical on every download.
import { addDays, parseDateOnly, type DateOnly } from '../deadlines';
import { escapeText } from './escape';
import { foldLine } from './fold';

export type DeadlineKind = 'return' | 'warranty';

export interface IcsEvent {
  receiptId: number;
  kind: DeadlineKind;
  date: DateOnly; // the deadline
  summary: string;
  description: string;
  isEstimated: boolean;
  dtstamp: string; // 'YYYYMMDDTHHMMSSZ', the receipt's created_at in UTC
  alarmLeadDays: number | null; // null omits the VALARM
}

export const MAX_ALARM_LEAD_DAYS = 60;

/**
 * An expiring personal document. It carries several reminders, one VALARM each, because a passport
 * or a policy needs weeks of notice, not the three days a return window does. The summary and
 * description are built by the caller from non-sensitive fields only (the document type and the
 * masked identifier), never a full ID number.
 */
export interface DocumentIcsEvent {
  documentId: number;
  date: DateOnly; // expires_on
  summary: string;
  description: string;
  dtstamp: string;
  /** Days before `date` for each reminder, for example [90, 30, 7]. Empty omits every VALARM. */
  reminderDays: number[];
  /** Word used in each alarm's text, for example 'Passport'. */
  label: string;
}

export const MAX_DOCUMENT_REMINDER_DAYS = 365;
export const MAX_DOCUMENT_REMINDERS = 8;

const DTSTAMP_RE = /^\d{8}T\d{6}Z$/;

const ESTIMATE_NOTE: Readonly<Record<DeadlineKind, string>> = {
  return: 'Estimated: standard 30-day policy assumed, not printed on the receipt.',
  warranty: 'Estimated: standard 365-day policy assumed, not printed on the receipt.',
};

const compact = (d: DateOnly): string => d.replace(/-/g, '');

function alarmText(kind: DeadlineKind, lead: number): string {
  const what = kind === 'return' ? 'Return window ends' : 'Warranty expires';
  if (lead === 0) return `${what} today`;
  return `${what} in ${lead} ${lead === 1 ? 'day' : 'days'}`;
}

function eventLines(e: IcsEvent): string[] {
  if (!Number.isSafeInteger(e.receiptId) || e.receiptId < 1) {
    throw new RangeError(`receiptId must be a positive integer, got ${e.receiptId}`);
  }
  if (e.kind !== 'return' && e.kind !== 'warranty') throw new RangeError(`unknown kind: ${String(e.kind)}`);
  if (parseDateOnly(e.date) === null) throw new RangeError(`invalid deadline date: ${JSON.stringify(e.date)}`);
  if (!DTSTAMP_RE.test(e.dtstamp)) throw new RangeError(`dtstamp must look like 20240314T101500Z, got ${JSON.stringify(e.dtstamp)}`);
  if (e.alarmLeadDays !== null && (!Number.isInteger(e.alarmLeadDays) || e.alarmLeadDays < 0 || e.alarmLeadDays > MAX_ALARM_LEAD_DAYS)) {
    throw new RangeError(`alarmLeadDays must be null or an integer from 0 to ${MAX_ALARM_LEAD_DAYS}, got ${e.alarmLeadDays}`);
  }
  const description = [e.description, e.isEstimated ? ESTIMATE_NOTE[e.kind] : ''].filter((p) => p !== '').join('\n');
  const lines = [
    'BEGIN:VEVENT',
    `UID:receipt-${e.receiptId}-${e.kind}@papertrail.local`,
    `DTSTAMP:${e.dtstamp}`,
    `DTSTART;VALUE=DATE:${compact(e.date)}`,
    // The end of an all-day event is exclusive, so it is the next day.
    `DTEND;VALUE=DATE:${compact(addDays(e.date, 1))}`,
    `SUMMARY:${escapeText(e.summary)}`,
  ];
  if (description !== '') lines.push(`DESCRIPTION:${escapeText(description)}`);
  lines.push('TRANSP:TRANSPARENT');
  if (e.alarmLeadDays !== null) {
    lines.push(
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `TRIGGER:-P${e.alarmLeadDays}D`,
      `DESCRIPTION:${escapeText(alarmText(e.kind, e.alarmLeadDays))}`,
      'END:VALARM',
    );
  }
  lines.push('END:VEVENT');
  return lines;
}

function documentAlarmText(label: string, lead: number): string {
  if (lead === 0) return `${label} expires today`;
  return `${label} expires in ${lead} ${lead === 1 ? 'day' : 'days'}`;
}

function documentEventLines(e: DocumentIcsEvent): string[] {
  if (!Number.isSafeInteger(e.documentId) || e.documentId < 1) {
    throw new RangeError(`documentId must be a positive integer, got ${e.documentId}`);
  }
  if (parseDateOnly(e.date) === null) throw new RangeError(`invalid expiry date: ${JSON.stringify(e.date)}`);
  if (!DTSTAMP_RE.test(e.dtstamp)) throw new RangeError(`dtstamp must look like 20240314T101500Z, got ${JSON.stringify(e.dtstamp)}`);
  if (!Array.isArray(e.reminderDays) || e.reminderDays.length > MAX_DOCUMENT_REMINDERS) {
    throw new RangeError(`reminderDays must be an array of at most ${MAX_DOCUMENT_REMINDERS} integers`);
  }
  for (const d of e.reminderDays) {
    if (!Number.isInteger(d) || d < 0 || d > MAX_DOCUMENT_REMINDER_DAYS) {
      throw new RangeError(`each reminder must be an integer from 0 to ${MAX_DOCUMENT_REMINDER_DAYS}, got ${d}`);
    }
  }
  // Furthest first, each lead once, so the feed reads 90, 30, 7 whatever order was stored.
  const leads = [...new Set(e.reminderDays)].sort((a, b) => b - a);
  const lines = [
    'BEGIN:VEVENT',
    `UID:document-${e.documentId}-expiry@papertrail.local`,
    `DTSTAMP:${e.dtstamp}`,
    `DTSTART;VALUE=DATE:${compact(e.date)}`,
    `DTEND;VALUE=DATE:${compact(addDays(e.date, 1))}`,
    `SUMMARY:${escapeText(e.summary)}`,
  ];
  if (e.description !== '') lines.push(`DESCRIPTION:${escapeText(e.description)}`);
  lines.push('TRANSP:TRANSPARENT');
  for (const lead of leads) {
    lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `TRIGGER:-P${lead}D`, `DESCRIPTION:${escapeText(documentAlarmText(e.label, lead))}`, 'END:VALARM');
  }
  lines.push('END:VEVENT');
  return lines;
}

const isDocumentEvent = (e: IcsEvent | DocumentIcsEvent): e is DocumentIcsEvent => 'documentId' in e;

/** One VCALENDAR with the events in the order given. Throws RangeError on an empty list. */
export function buildCalendar(events: Array<IcsEvent | DocumentIcsEvent>): string {
  if (events.length === 0) throw new RangeError('buildCalendar: a calendar needs at least one event');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//PaperTrail//Vault 1.0//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    ...events.flatMap((e) => (isDocumentEvent(e) ? documentEventLines(e) : eventLines(e))),
    'END:VCALENDAR',
  ];
  return lines.map(foldLine).join('');
}
