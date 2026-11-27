import { describe, expect, it } from 'vitest';
import { buildCalendar, type DocumentIcsEvent, type IcsEvent } from '@/lib/ics/build';
import { unfold } from '@/lib/ics/fold';

const doc: DocumentIcsEvent = {
  documentId: 7,
  date: '2031-04-11',
  summary: 'Passport expires (XXXX4567)',
  description: 'Personal document #7.',
  dtstamp: '20240314T101500Z',
  reminderDays: [90, 30, 7],
  label: 'Passport',
};
const receipt: IcsEvent = {
  receiptId: 1, kind: 'warranty', date: '2025-03-14', summary: 'Warranty expires: Headphones', description: 'Receipt #1.',
  isEstimated: false, dtstamp: '20240314T101500Z', alarmLeadDays: 3,
};
const lines = (ics: string): string[] => unfold(ics).split('\r\n');
const triggers = (ics: string): string[] => lines(ics).filter((l) => l.startsWith('TRIGGER:'));

describe('buildCalendar with a document event', () => {
  it('writes one all-day event with three VALARMs at 90, 30 and 7 days, in that order', () => {
    const out = lines(buildCalendar([doc]));
    expect(out.slice(0, 5)).toEqual(['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//PaperTrail//Vault 1.0//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH']);
    const event = out.slice(out.indexOf('BEGIN:VEVENT'), out.indexOf('END:VEVENT') + 1);
    expect(event).toEqual([
      'BEGIN:VEVENT',
      'UID:document-7-expiry@papertrail.local',
      'DTSTAMP:20240314T101500Z',
      'DTSTART;VALUE=DATE:20310411',
      'DTEND;VALUE=DATE:20310412',
      'SUMMARY:Passport expires (XXXX4567)',
      'DESCRIPTION:Personal document #7.',
      'TRANSP:TRANSPARENT',
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-P90D', 'DESCRIPTION:Passport expires in 90 days', 'END:VALARM',
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-P30D', 'DESCRIPTION:Passport expires in 30 days', 'END:VALARM',
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-P7D', 'DESCRIPTION:Passport expires in 7 days', 'END:VALARM',
      'END:VEVENT',
    ]);
  });

  it('sorts the reminders furthest first and writes each lead once, whatever order was stored', () => {
    expect(triggers(buildCalendar([{ ...doc, reminderDays: [7, 90, 30, 7, 90] }]))).toEqual(['TRIGGER:-P90D', 'TRIGGER:-P30D', 'TRIGGER:-P7D']);
  });

  it('words the alarms for one day and for the day itself', () => {
    const out = unfold(buildCalendar([{ ...doc, reminderDays: [1, 0] }]));
    expect(out).toContain('DESCRIPTION:Passport expires in 1 day\r\n');
    expect(out).toContain('DESCRIPTION:Passport expires today\r\n');
    expect(out).toContain('TRIGGER:-P0D');
  });

  it('writes no VALARM for an empty schedule, and no DESCRIPTION for an empty description', () => {
    const out = unfold(buildCalendar([{ ...doc, reminderDays: [], description: '' }]));
    expect(out).not.toContain('VALARM');
    expect(out).not.toContain('DESCRIPTION');
  });

  it('is byte-identical for the same input, and keeps receipts and documents in the order given', () => {
    expect(buildCalendar([doc])).toBe(buildCalendar([doc]));
    const out = lines(buildCalendar([receipt, doc, { ...doc, documentId: 8 }]));
    expect(out.filter((l) => l.startsWith('UID:'))).toEqual([
      'UID:receipt-1-warranty@papertrail.local',
      'UID:document-7-expiry@papertrail.local',
      'UID:document-8-expiry@papertrail.local',
    ]);
  });

  it('gives a receipt its single alarm and a document its schedule in one calendar', () => {
    expect(triggers(buildCalendar([receipt, doc]))).toEqual(['TRIGGER:-P3D', 'TRIGGER:-P90D', 'TRIGGER:-P30D', 'TRIGGER:-P7D']);
  });

  it('escapes special characters and folds long lines to 75 octets', () => {
    const out = buildCalendar([{ ...doc, summary: `Passport; expires, "soon"\n${'é'.repeat(80)}` }]);
    expect(out).toContain('Passport\\; expires\\, ');
    for (const physical of out.split('\r\n')) expect(Buffer.byteLength(physical)).toBeLessThanOrEqual(75);
  });

  it('rejects an invalid event with RangeError', () => {
    const bad: Array<Partial<DocumentIcsEvent>> = [
      { documentId: 0 },
      { documentId: 1.5 },
      { documentId: -3 },
      { date: '2031-02-30' },
      { date: 'soon' },
      { dtstamp: '2024-03-14' },
      { reminderDays: [-1] },
      { reminderDays: [1.5] },
      { reminderDays: [366] },
      { reminderDays: [1, 2, 3, 4, 5, 6, 7, 8, 9] },
      { reminderDays: 'x' as unknown as number[] },
    ];
    for (const patch of bad) expect(() => buildCalendar([{ ...doc, ...patch }]), JSON.stringify(patch)).toThrow(RangeError);
  });

  it('accepts the largest allowed lead of 365 days and eight reminders', () => {
    expect(triggers(buildCalendar([{ ...doc, reminderDays: [365] }]))).toEqual(['TRIGGER:-P365D']);
    expect(triggers(buildCalendar([{ ...doc, reminderDays: [1, 2, 3, 4, 5, 6, 7, 8] }]))).toHaveLength(8);
  });

  it('still throws on an empty list', () => {
    expect(() => buildCalendar([])).toThrow(RangeError);
  });
});
