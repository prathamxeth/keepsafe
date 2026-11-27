// Feature: personal-vault, Property: zero-invention extraction
// **Validates: a field is filled only from printed, labeled, unambiguous text.**
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { extractPersonalDoc, isValidAadhaar, isValidPan, maskIdentifier, verhoeffCheckDigit, verhoeffValid } from '@/lib/extract/personalDoc';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number): string => String(n).padStart(2, '0');

/** A real calendar date in 1990..2070 (the extractor accepts 1900..2100, and the test adds up to 20 years), so its printed forms are unambiguous or provably ordered. */
const calendarDate = fc
  .record({ y: fc.integer({ min: 1990, max: 2070 }), m: fc.integer({ min: 1, max: 12 }), d: fc.integer({ min: 13, max: 28 }) })
  .map(({ y, m, d }) => ({ iso: `${y}-${pad(m)}-${pad(d)}`, y, m, d }));

const printed = (d: { y: number; m: number; d: number; iso: string }, style: 'iso' | 'text' | 'dmy'): string =>
  style === 'iso' ? d.iso : style === 'text' ? `${d.d} ${MONTHS[d.m - 1]} ${d.y}` : `${pad(d.d)}/${pad(d.m)}/${d.y}`;

const anyText = fc.oneof(fc.string({ maxLength: 400 }), fc.lorem({ maxCount: 60 }), fc.array(fc.constantFrom('Name:', 'Date of Expiry', 'Passport No', 'PASSPORT', 'Insurance', 'Policy Number:', '\n', ' ', '12/05/2030', '2030-05-12', 'ABCPE1234F', '2345 6789 0124', 'Aadhaar', 'Valid till'), { maxLength: 30 }).map((a) => a.join(' ')));

describe('extractPersonalDoc properties', () => {
  it('never throws and always returns a self-consistent result, for any text', () => {
    fc.assert(
      fc.property(anyText, (text) => {
        const r = extractPersonalDoc(text);
        expect(r.needs_review).toBe(r.review_reasons.length > 0);
        expect(new Set(r.review_reasons).size).toBe(r.review_reasons.length);
        for (const d of [r.issued_on, r.expires_on, r.dob]) if (d !== null) expect(d).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        if (r.identifier === null) expect(r.identifier_masked).toBeNull();
        if (r.expires_on !== null && r.issued_on !== null) expect(r.expires_on >= r.issued_on).toBe(true);
      }),
    );
  });

  it('invents no date: text with no four-digit year yields no date at all', () => {
    fc.assert(
      fc.property(anyText.filter((t) => !/\d{4}/.test(t)), (text) => {
        const r = extractPersonalDoc(text);
        expect(r.issued_on).toBeNull();
        expect(r.expires_on).toBeNull();
        expect(r.dob).toBeNull();
      }),
    );
  });

  it('every date returned is one that is printed in the text, in some supported form', () => {
    fc.assert(
      fc.property(anyText, (text) => {
        const r = extractPersonalDoc(text);
        for (const iso of [r.issued_on, r.expires_on, r.dob]) {
          if (iso === null) continue;
          const [y, m, d] = iso.split('-').map(Number);
          const forms = [iso, `${pad(d)}/${pad(m)}/${y}`, `${d}/${m}/${y}`, `${pad(m)}/${pad(d)}/${y}`, `${m}/${d}/${y}`];
          const t = text.replace(/\s+/g, ' ');
          const textual = new RegExp(`(?:\\b${d}(?:st|nd|rd|th)? ${MONTHS[m - 1]}[a-z]*\\.?,? ${y}|${MONTHS[m - 1]}[a-z]*\\.? ${d}(?:st|nd|rd|th)?,? ${y})`, 'i');
          const numeric = [`${pad(d)}.${pad(m)}.${y}`, `${pad(d)}-${pad(m)}-${y}`, `${d}-${m}-${y}`, `${d}.${m}.${y}`, `${pad(m)}-${pad(d)}-${y}`, `${pad(m)}.${pad(d)}.${y}`];
          const sloppy = t.replace(/\s?([/.-])\s?/g, '$1');
          expect([...forms, ...numeric].some((f) => sloppy.includes(f)) || textual.test(t) || new RegExp(`${d}[ -]${MONTHS[m - 1]}`, 'i').test(t)).toBe(true);
        }
      }),
    );
  });

  it('every identifier returned is printed in the text', () => {
    fc.assert(
      fc.property(anyText, (text) => {
        const r = extractPersonalDoc(text);
        if (r.identifier === null) return;
        const squashed = text.toUpperCase().replace(/[ -]/g, '');
        expect(squashed).toContain(r.identifier.replace(/[ -]/g, ''));
      }),
    );
  });

  it('reads back exactly the dates that a generated passport prints, in any supported style', () => {
    fc.assert(
      fc.property(calendarDate, fc.integer({ min: 1, max: 20 }), fc.constantFrom('iso', 'text', 'dmy'), (issue, years, style) => {
        const expiry = { y: issue.y + years, m: issue.m, d: issue.d, iso: `${issue.y + years}-${pad(issue.m)}-${pad(issue.d)}` };
        const text = `PASSPORT\nPassport No: K1234567\nName: Test Holder\nDate of Issue: ${printed(issue, style as 'iso')}\nDate of Expiry: ${printed(expiry, style as 'iso')}`;
        const r = extractPersonalDoc(text);
        expect(r.doc_type).toBe('passport');
        expect(r.issued_on).toBe(issue.iso);
        expect(r.expires_on).toBe(expiry.iso);
        expect(r.needs_review).toBe(false);
      }),
    );
  });

  it('a missing expiry stays missing, however many other dates are printed', () => {
    fc.assert(
      fc.property(calendarDate, calendarDate, (issue, dob) => {
        const r = extractPersonalDoc(`PASSPORT\nPassport No: K1234567\nName: Test Holder\nDate of Birth: ${dob.iso}\nDate of Issue: ${issue.iso}`);
        expect(r.expires_on).toBeNull();
        expect(r.review_reasons).toContain('missing_expiry');
      }),
    );
  });

  it('a Verhoeff check digit validates, and any single-digit change is caught', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[2-9][0-9]{10}$/), fc.nat(11), fc.integer({ min: 1, max: 9 }), (payload, pos, delta) => {
        const full = payload + verhoeffCheckDigit(payload);
        expect(verhoeffValid(full)).toBe(true);
        expect(isValidAadhaar(full)).toBe(true);
        const digits = [...full];
        digits[pos] = String((Number(digits[pos]) + delta) % 10);
        expect(verhoeffValid(digits.join(''))).toBe(false);
      }),
    );
  });

  it('a generated, valid Aadhaar is read, masked to its last four, and the plain number never appears in the mask', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[2-9][0-9]{10}$/), fc.constantFrom('', ' ', '-'), (payload, sep) => {
        const n = payload + verhoeffCheckDigit(payload);
        const printedNumber = [n.slice(0, 4), n.slice(4, 8), n.slice(8)].join(sep);
        const r = extractPersonalDoc(`Aadhaar\nGovernment of India\n${printedNumber}`);
        expect(r.doc_type).toBe('aadhaar');
        expect(r.identifier).toBe(n);
        expect(r.identifier_masked).toBe(`XXXX XXXX ${n.slice(8)}`);
        expect(r.identifier_masked).not.toContain(n.slice(0, 8));
      }),
    );
  });

  it('a 12-digit number that fails the checksum is never returned as an Aadhaar number', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[2-9][0-9]{11}$/).filter((n) => !verhoeffValid(n)), (n) => {
        const r = extractPersonalDoc(`Aadhaar\nUIDAI\n${n.slice(0, 4)} ${n.slice(4, 8)} ${n.slice(8)}`);
        expect(r.identifier).toBeNull();
        expect(r.identifier_valid).toBe(false);
      }),
    );
  });

  it('PAN: valid shape is read, an invalid category letter is refused', () => {
    const letters = fc.stringMatching(/^[A-Z]{3}$/);
    const category = fc.constantFrom(...'ABCFGHJLPT'.split(''));
    fc.assert(
      fc.property(letters, category, fc.constantFrom(...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')), fc.stringMatching(/^[0-9]{4}$/), fc.constantFrom(...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')), (a, c, e, digits, last) => {
        const pan = `${a}${c}${e}${digits}${last}`;
        expect(isValidPan(pan)).toBe(true);
        const r = extractPersonalDoc(`INCOME TAX DEPARTMENT\nPermanent Account Number\n${pan}`);
        expect(r.identifier).toBe(pan);
        expect(r.identifier_masked).toBe(`XXXXXX${pan.slice(6)}`);
        const badCategory = `${a}${'DEIKMNOQRSUVWXYZ'[digits.length % 16]}${e}${digits}${last}`;
        expect(isValidPan(badCategory)).toBe(false);
      }),
    );
  });

  it('a mask never reveals more than four characters and never holds five digits in a row', () => {
    fc.assert(
      fc.property(fc.constantFrom('aadhaar', 'pan', 'passport', 'driving_license', 'insurance', 'other' as const), fc.stringMatching(/^[A-Z0-9][A-Z0-9 /-]{3,24}$/), (type, id) => {
        const masked = maskIdentifier(type, id);
        const visible = [...masked].filter((c) => /[A-Za-z0-9]/.test(c) && c !== 'X');
        expect(masked).toHaveLength(id.length);
        expect(visible.length).toBeLessThanOrEqual(4);
        expect(masked).not.toMatch(/\d{5}/);
      }),
    );
  });
});
