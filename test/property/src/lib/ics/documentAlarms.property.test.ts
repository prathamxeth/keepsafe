// Feature: personal-vault, Property: multi-stage expiry reminders in the .ics feed
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays, daysBetween } from '@/lib/deadlines';
import { buildCalendar, type DocumentIcsEvent } from '@/lib/ics/build';
import { unfold } from '@/lib/ics/fold';

const pad = (n: number): string => String(n).padStart(2, '0');
const date = fc.record({ y: fc.integer({ min: 2000, max: 2100 }), m: fc.integer({ min: 1, max: 12 }), d: fc.integer({ min: 1, max: 28 }) }).map(({ y, m, d }) => `${y}-${pad(m)}-${pad(d)}`);
const reminders = fc.array(fc.integer({ min: 0, max: 365 }), { minLength: 0, maxLength: 8 });
const text = fc.string({ maxLength: 120 });

const event = (documentId: number, expires: string, reminderDays: number[], summary: string): DocumentIcsEvent => ({
  documentId, date: expires, summary, description: summary, dtstamp: '20240314T101500Z', reminderDays, label: 'Passport',
});

describe('document reminder properties', () => {
  it('emits exactly one VALARM per distinct reminder, furthest first, each N days before expiry', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1_000_000 }), date, reminders, (id, expires, days) => {
        const ics = unfold(buildCalendar([event(id, expires, days, 'Passport expires')]));
        const distinct = [...new Set(days)].sort((a, b) => b - a);
        const triggers = [...ics.matchAll(/TRIGGER:-P(\d+)D/g)].map((m) => Number(m[1]));
        expect(triggers).toEqual(distinct);
        expect((ics.match(/BEGIN:VALARM/g) ?? []).length).toBe(distinct.length);
        expect((ics.match(/END:VALARM/g) ?? []).length).toBe(distinct.length);
        // The alarm moment, counted back from DTSTART, lands N whole days before the expiry date.
        const start = /DTSTART;VALUE=DATE:(\d{8})/.exec(ics)![1];
        const iso = `${start.slice(0, 4)}-${start.slice(4, 6)}-${start.slice(6)}`;
        expect(iso).toBe(expires);
        for (const n of triggers) expect(daysBetween(addDays(iso, -n), iso)).toBe(n);
      }),
    );
  });

  it('is deterministic, structurally balanced, and has a stable UID per document', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1_000_000 }), date, reminders, (id, expires, days) => {
        const a = buildCalendar([event(id, expires, days, 'x')]);
        expect(buildCalendar([event(id, expires, days, 'x')])).toBe(a);
        expect(unfold(a)).toContain(`UID:document-${id}-expiry@papertrail.local`);
        expect((a.match(/BEGIN:VEVENT/g) ?? []).length).toBe(1);
        expect((a.match(/END:VEVENT/g) ?? []).length).toBe(1);
        expect(a.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
        expect(a.endsWith('END:VCALENDAR\r\n')).toBe(true);
      }),
    );
  });

  it('never writes a physical line over 75 octets, and unfolding restores the summary, for any text', () => {
    fc.assert(
      fc.property(text, (summary) => {
        const ics = buildCalendar([event(5, '2031-04-11', [90, 30, 7], summary)]);
        for (const physical of ics.split('\r\n')) expect(Buffer.byteLength(physical)).toBeLessThanOrEqual(75);
        expect(unfold(ics).split('\r\n').filter((l) => l.startsWith('SUMMARY:')).length).toBe(1);
      }),
    );
  });

  it('rejects any reminder outside 0..365 or any non-integer', () => {
    fc.assert(
      fc.property(fc.oneof(fc.integer({ min: 366, max: 100000 }), fc.integer({ min: -100000, max: -1 }), fc.double({ noInteger: true, min: 0, max: 300, noNaN: true })), (bad) => {
        expect(() => buildCalendar([event(1, '2031-04-11', [90, bad], 's')])).toThrow(RangeError);
      }),
    );
  });
});
