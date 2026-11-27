import { describe, expect, it } from 'vitest';
import { buildCalendar, type IcsEvent } from '@/lib/ics/build';
import { escapeText, unescapeText } from '@/lib/ics/escape';
import { foldLine, unfold } from '@/lib/ics/fold';

const base: IcsEvent = {
  receiptId: 1,
  kind: 'warranty',
  date: '2025-03-14',
  summary: 'Warranty expires: Sony WH-1000XM5 (BestBuy)',
  description: 'Receipt #1, purchased 2024-03-14.',
  isEstimated: false,
  dtstamp: '20240314T101500Z',
  alarmLeadDays: 3,
};
const lines = (ics: string): string[] => unfold(ics).split('\r\n');

describe('buildCalendar', () => {
  it('writes the exact header, footer and event structure', () => {
    expect(buildCalendar([base])).toBe(
      [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//PaperTrail//Vault 1.0//EN',
        'CALSCALE:GREGORIAN',
        'METHOD:PUBLISH',
        'BEGIN:VEVENT',
        'UID:receipt-1-warranty@papertrail.local',
        'DTSTAMP:20240314T101500Z',
        'DTSTART;VALUE=DATE:20250314',
        'DTEND;VALUE=DATE:20250315',
        'SUMMARY:Warranty expires: Sony WH-1000XM5 (BestBuy)',
        'DESCRIPTION:Receipt #1\\, purchased 2024-03-14.',
        'TRANSP:TRANSPARENT',
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        'TRIGGER:-P3D',
        'DESCRIPTION:Warranty expires in 3 days',
        'END:VALARM',
        'END:VEVENT',
        'END:VCALENDAR',
        '',
      ].join('\r\n'),
    );
  });

  it('describes a return alarm and handles one day and the same day', () => {
    const l = (n: number) => lines(buildCalendar([{ ...base, kind: 'return', alarmLeadDays: n }]));
    expect(l(3)).toContain('DESCRIPTION:Return window ends in 3 days');
    expect(l(1)).toContain('DESCRIPTION:Return window ends in 1 day');
    expect(l(0)).toContain('DESCRIPTION:Return window ends today');
    expect(l(0)).toContain('TRIGGER:-P0D');
  });

  it('omits the VALARM when alarmLeadDays is null', () => {
    const out = lines(buildCalendar([{ ...base, alarmLeadDays: null }]));
    expect(out).not.toContain('BEGIN:VALARM');
    expect(out.some((l) => l.startsWith('TRIGGER'))).toBe(false);
  });

  it('adds the estimated note for an estimated deadline, per kind, and never for a printed one', () => {
    const est = (kind: 'return' | 'warranty', isEstimated: boolean, description = '') =>
      lines(buildCalendar([{ ...base, kind, isEstimated, description }])).filter((l) => l.startsWith('DESCRIPTION:') && l.includes('Estimated'));
    expect(est('return', true)).toEqual(['DESCRIPTION:Estimated: standard 30-day policy assumed\\, not printed on the receipt.']);
    expect(est('warranty', true)).toEqual(['DESCRIPTION:Estimated: standard 365-day policy assumed\\, not printed on the receipt.']);
    expect(est('return', false)).toEqual([]);
    expect(est('warranty', false, 'Receipt #1')).toEqual([]);
  });

  it('puts the caller description and the estimated note on separate lines of one DESCRIPTION', () => {
    const out = buildCalendar([{ ...base, kind: 'return', isEstimated: true, description: 'Receipt #7' }]);
    expect(lines(out)).toContain('DESCRIPTION:Receipt #7\\nEstimated: standard 30-day policy assumed\\, not printed on the receipt.');
  });

  it('omits DESCRIPTION when there is nothing to say', () => {
    const out = lines(buildCalendar([{ ...base, description: '', alarmLeadDays: null }]));
    expect(out.some((l) => l.startsWith('DESCRIPTION'))).toBe(false);
  });

  it('is byte-identical for the same input', () => {
    expect(buildCalendar([base, { ...base, receiptId: 2 }])).toBe(buildCalendar([{ ...base }, { ...base, receiptId: 2 }]));
  });

  it('keeps the events in the order given, and the UID is stable per receipt and kind', () => {
    const out = lines(buildCalendar([{ ...base, receiptId: 9 }, { ...base, receiptId: 2, kind: 'return' }]));
    expect(out.filter((l) => l.startsWith('UID:'))).toEqual([
      'UID:receipt-9-warranty@papertrail.local',
      'UID:receipt-2-return@papertrail.local',
    ]);
  });

  it('the end of an all-day event is the next day, across month, year and leap-day boundaries', () => {
    const end = (date: string) => lines(buildCalendar([{ ...base, date }])).find((l) => l.startsWith('DTEND'));
    expect(end('2023-12-31')).toBe('DTEND;VALUE=DATE:20240101');
    expect(end('2024-02-28')).toBe('DTEND;VALUE=DATE:20240229');
    expect(end('2024-02-29')).toBe('DTEND;VALUE=DATE:20240301');
    expect(end('2023-02-28')).toBe('DTEND;VALUE=DATE:20230301');
  });

  it('escapes and folds a long summary with special characters', () => {
    const summary = `Warranty expires: ${'日本語のレシート; '.repeat(12)}😀, back\\slash\nnext line`;
    const out = buildCalendar([{ ...base, summary }]);
    for (const physical of out.split('\r\n')) expect(Buffer.byteLength(physical)).toBeLessThanOrEqual(75);
    expect(lines(out)).toContain(`SUMMARY:${escapeText(summary)}`);
    expect(unescapeText(escapeText(summary))).toBe(summary);
  });

  it('throws RangeError on an empty list', () => {
    expect(() => buildCalendar([])).toThrow(RangeError);
  });

  it('throws RangeError on invalid events', () => {
    const bad: Partial<IcsEvent>[] = [
      { receiptId: 0 },
      { receiptId: 1.5 },
      { date: '2023-02-30' },
      { date: 'tomorrow' },
      { dtstamp: '2024-03-14T10:15:00Z' },
      { kind: 'other' as never },
      { alarmLeadDays: -1 },
      { alarmLeadDays: 61 },
      { alarmLeadDays: 2.5 },
    ];
    for (const b of bad) expect(() => buildCalendar([{ ...base, ...b }]), JSON.stringify(b)).toThrow(RangeError);
  });
});

describe('escapeText and unescapeText', () => {
  it('escapes backslash first, then semicolon, comma and line breaks', () => {
    expect(escapeText('a\\b;c,d')).toBe('a\\\\b\\;c\\,d');
    expect(escapeText('one\r\ntwo\nthree\rfour')).toBe('one\\ntwo\\nthree\\nfour');
  });

  it('removes control characters except tab', () => {
    expect(escapeText('a\u0000b\u0007c\td\u007fe')).toBe('abc\tde');
  });

  it('does not misread an escaped backslash followed by n', () => {
    expect(escapeText('\\n')).toBe('\\\\n');
    expect(unescapeText('\\\\n')).toBe('\\n');
    expect(unescapeText('a\\nb')).toBe('a\nb');
    expect(unescapeText('a\\Nb')).toBe('a\nb');
  });

  it('keeps a trailing lone backslash and an unknown escape character', () => {
    expect(unescapeText('abc\\')).toBe('abc\\');
    expect(unescapeText('a\\xb')).toBe('axb');
  });
});

describe('foldLine and unfold', () => {
  it('leaves a short line alone and ends it with CRLF', () => {
    expect(foldLine('SUMMARY:hi')).toBe('SUMMARY:hi\r\n');
  });

  it('folds at exactly 75 octets and starts each continuation with one space', () => {
    const line = 'X'.repeat(200);
    const folded = foldLine(line).split('\r\n').slice(0, -1);
    expect(folded.map((l) => l.length)).toEqual([75, 75, 52]); // 75, then 1 space + 74, then 1 + 51
    expect(folded[1].startsWith(' ')).toBe(true);
    expect(unfold(foldLine(line))).toBe(line);
  });

  it('does not fold a line of exactly 75 octets', () => {
    expect(foldLine('Y'.repeat(75)).split('\r\n')).toEqual(['Y'.repeat(75), '']);
    expect(foldLine('Y'.repeat(76)).split('\r\n')).toEqual(['Y'.repeat(75), ' Y', '']);
  });

  it('never splits a multi-byte character or a surrogate pair', () => {
    for (const unit of ['é', '日', '😀']) {
      for (let pad = 0; pad < 6; pad++) {
        const line = 'a'.repeat(70 + pad) + unit.repeat(10);
        const folded = foldLine(line);
        for (const physical of folded.split('\r\n').slice(0, -1)) {
          expect(Buffer.byteLength(physical)).toBeLessThanOrEqual(75);
          expect(() => new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(physical))).not.toThrow();
        }
        expect(unfold(folded)).toBe(line);
      }
    }
  });

  it('keeps a leading space of the content, which is not a fold', () => {
    expect(unfold(foldLine(`  ${'z'.repeat(100)}`))).toBe(`  ${'z'.repeat(100)}`);
  });

  it('rejects a line that contains CR or LF', () => {
    expect(() => foldLine('a\nb')).toThrow(RangeError);
    expect(() => foldLine('a\rb')).toThrow(RangeError);
  });

  it('unfold accepts a tab as the fold character and an empty line', () => {
    expect(unfold('abc\r\n\tdef\r\n')).toBe('abcdef');
    expect(unfold(foldLine(''))).toBe('');
  });
});
