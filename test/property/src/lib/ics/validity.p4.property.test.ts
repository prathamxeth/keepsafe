// Feature: papertrail, Property 4: .ics validity
// **Validates: Requirements 3.1**
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildCalendar, type DeadlineKind, type IcsEvent } from '@/lib/ics/build';
import { escapeText, unescapeText } from '@/lib/ics/escape';
import { foldLine, unfold } from '@/lib/ics/fold';

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------
const SPECIALS = [';', ',', '\\', '\n', ':', '"', ' ', 'é', '日', '本', '😀', '🧾', 'a', 'Z', '\t', '\\n', '\\;'];
/** Text heavy in the characters that need escaping, and in 2, 3 and 4 octet characters. */
const text: fc.Arbitrary<string> = fc
  .oneof(
    fc.array(fc.constantFrom(...SPECIALS), { maxLength: 160 }).map((a) => a.join('')),
    fc.string({ unit: 'grapheme', maxLength: 120 }),
    fc.array(fc.oneof(fc.constantFrom(...SPECIALS), fc.string({ unit: 'grapheme', maxLength: 6 })), { maxLength: 40 }).map((a) => a.join('')),
  )
  // Escaping removes control characters and turns CR into a line break, so the round trip is
  // asserted on text without them. (Line feeds are kept: they are the point.)
  // eslint-disable-next-line no-control-regex
  .map((s) => s.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, ''));

const pad = (n: number, w: number): string => String(n).padStart(w, '0');
const isoDate: fc.Arbitrary<string> = fc
  .record({ y: fc.integer({ min: 1900, max: 2200 }), m: fc.integer({ min: 1, max: 12 }) })
  .chain(({ y, m }) => {
    const last = [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
    return fc.oneof(fc.integer({ min: 1, max: last }), fc.constantFrom(1, last, last - 1)).map((d) => `${pad(y, 4)}-${pad(m, 2)}-${pad(d, 2)}`);
  });
/** Dec 31, Feb 28 and Feb 29 are always in the mix. */
const edgeDate = fc.oneof(
  fc.integer({ min: 1900, max: 2200 }).map((y) => `${pad(y, 4)}-12-31`),
  fc.constantFrom(2023, 2024, 2100, 2000).map((y) => `${y}-02-28`),
  fc.constantFrom(2024, 2000, 2096).map((y) => `${y}-02-29`),
);
const date = fc.oneof(isoDate, edgeDate);
const kind: fc.Arbitrary<DeadlineKind> = fc.constantFrom('return', 'warranty');
const dtstamp = fc
  .record({ y: fc.integer({ min: 2000, max: 2100 }), mo: fc.integer({ min: 1, max: 12 }), d: fc.integer({ min: 1, max: 28 }), h: fc.integer({ min: 0, max: 23 }), mi: fc.integer({ min: 0, max: 59 }), s: fc.integer({ min: 0, max: 59 }) })
  .map(({ y, mo, d, h, mi, s }) => `${pad(y, 4)}${pad(mo, 2)}${pad(d, 2)}T${pad(h, 2)}${pad(mi, 2)}${pad(s, 2)}Z`);

const event: fc.Arbitrary<IcsEvent> = fc.record({
  receiptId: fc.integer({ min: 1, max: 1_000_000_000 }),
  kind,
  date,
  summary: text,
  description: text,
  isEstimated: fc.boolean(),
  dtstamp,
  alarmLeadDays: fc.option(fc.integer({ min: 0, max: 60 }), { nil: null }),
});
const events = fc.array(event, { minLength: 1, maxLength: 4 });

const utf8Strict = new TextDecoder('utf-8', { fatal: true });
const nextDay = (iso: string): string => {
  const t = Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) + 86_400_000;
  const d = new Date(t);
  return `${pad(d.getUTCFullYear(), 4)}${pad(d.getUTCMonth() + 1, 2)}${pad(d.getUTCDate(), 2)}`;
};

// ---------------------------------------------------------------------------
// Property 4
// ---------------------------------------------------------------------------
describe('Property 4: .ics validity', () => {
  it('every physical line is at most 75 octets and strictly decodable UTF-8', () => {
    fc.assert(
      fc.property(events, (evs) => {
        const out = buildCalendar(evs);
        const bytes = Buffer.from(out, 'utf8');
        // Decode the real bytes of every physical line: a split multi-byte character would fail here.
        let start = 0;
        for (let i = 0; i < bytes.length - 1; i++) {
          if (bytes[i] === 0x0d && bytes[i + 1] === 0x0a) {
            const line = bytes.subarray(start, i);
            expect(line.length).toBeLessThanOrEqual(75);
            expect(() => utf8Strict.decode(line)).not.toThrow();
            start = i + 2;
          }
        }
        expect(start).toBe(bytes.length); // nothing after the last CRLF
      }),
    );
  });

  it('uses CRLF only and ends with a final CRLF', () => {
    fc.assert(
      fc.property(events, (evs) => {
        const out = buildCalendar(evs);
        expect(out.endsWith('\r\n')).toBe(true);
        expect(out.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
        expect(out.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
        expect(out.endsWith('END:VCALENDAR\r\n')).toBe(true);
      }),
    );
  });

  it('folding is lossless: no text is lost or changed across a fold', () => {
    fc.assert(
      fc.property(events, (evs) => {
        const logical = unfold(buildCalendar(evs)).split('\r\n');
        const summaries = logical.filter((l) => l.startsWith('SUMMARY:'));
        expect(summaries).toEqual(evs.map((e) => `SUMMARY:${escapeText(e.summary)}`));
        for (const e of evs) expect(unescapeText(`${escapeText(e.summary)}`)).toBe(e.summary);
      }),
    );
  });

  it('unfold(foldLine(x)) === x for any single line', () => {
    fc.assert(
      fc.property(
        fc.oneof(text, fc.string({ unit: 'grapheme', maxLength: 300 })).map((s) => s.replace(/[\r\n]/g, '')),
        (x) => {
          const folded = foldLine(x);
          expect(unfold(folded)).toBe(x);
          for (const physical of folded.split('\r\n').slice(0, -1)) {
            expect(Buffer.byteLength(physical, 'utf8')).toBeLessThanOrEqual(75);
          }
        },
      ),
    );
  });

  it('unescapeText(escapeText(s)) === s', () => {
    fc.assert(
      fc.property(text, (s) => {
        const escaped = escapeText(s);
        expect(unescapeText(escaped)).toBe(s);
        expect(escaped).not.toMatch(/[\r\n]/);
      }),
    );
  });

  it('DTEND is DTSTART plus one day, including at Dec 31 and Feb 28/29', () => {
    fc.assert(
      fc.property(events, (evs) => {
        const logical = unfold(buildCalendar(evs)).split('\r\n');
        const starts = logical.filter((l) => l.startsWith('DTSTART;VALUE=DATE:')).map((l) => l.slice('DTSTART;VALUE=DATE:'.length));
        const ends = logical.filter((l) => l.startsWith('DTEND;VALUE=DATE:')).map((l) => l.slice('DTEND;VALUE=DATE:'.length));
        expect(starts).toEqual(evs.map((e) => e.date.replace(/-/g, '')));
        expect(ends).toEqual(evs.map((e) => nextDay(e.date)));
      }),
    );
  });

  it('the UID is the same for the same receipt id and kind, and different for a different pair', () => {
    fc.assert(
      fc.property(event, event, (a, b) => {
        const uid = (e: IcsEvent): string => {
          const line = unfold(buildCalendar([e])).split('\r\n').find((l) => l.startsWith('UID:'));
          return line as string;
        };
        const same = a.receiptId === b.receiptId && a.kind === b.kind;
        expect(uid(a) === uid(b)).toBe(same);
        expect(uid(a)).toBe(`UID:receipt-${a.receiptId}-${a.kind}@papertrail.local`);
        // Everything but the identity can change without changing the UID.
        expect(uid({ ...a, summary: 'other', date: '2030-01-01', isEstimated: !a.isEstimated })).toBe(uid(a));
      }),
    );
  });

  it('is deterministic: the same events give the same bytes', () => {
    fc.assert(fc.property(events, (evs) => buildCalendar(evs) === buildCalendar(evs.map((e) => ({ ...e })))));
  });

  it('an alarm appears if and only if alarmLeadDays is not null, with TRIGGER:-P<N>D', () => {
    fc.assert(
      fc.property(event, (e) => {
        const logical = unfold(buildCalendar([e])).split('\r\n');
        const triggers = logical.filter((l) => l.startsWith('TRIGGER:'));
        expect(triggers).toEqual(e.alarmLeadDays === null ? [] : [`TRIGGER:-P${e.alarmLeadDays}D`]);
        expect(logical.includes('BEGIN:VALARM')).toBe(e.alarmLeadDays !== null);
      }),
    );
  });
});
