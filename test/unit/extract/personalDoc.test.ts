import { describe, expect, it } from 'vitest';
import {
  extractPersonalDoc,
  isValidAadhaar,
  isValidPan,
  maskIdentifier,
  verhoeffCheckDigit,
  verhoeffValid,
} from '@/lib/extract/personalDoc';

/** A syntactically valid, checksum-valid 12-digit Aadhaar number built from an 11-digit payload. */
const aadhaar = (payload = '23456789012'): string => payload + verhoeffCheckDigit(payload);
const grouped = (n: string): string => `${n.slice(0, 4)} ${n.slice(4, 8)} ${n.slice(8)}`;

describe('Verhoeff checksum', () => {
  it('matches the published example (236 -> check digit 3)', () => {
    expect(verhoeffCheckDigit('236')).toBe('3');
    expect(verhoeffValid('2363')).toBe(true);
    expect(verhoeffValid('2364')).toBe(false);
  });

  it('rejects non-digits and accepts a generated Aadhaar', () => {
    expect(verhoeffValid('23a3')).toBe(false);
    expect(verhoeffValid('')).toBe(false);
    expect(() => verhoeffCheckDigit('12x')).toThrow(RangeError);
    expect(isValidAadhaar(aadhaar())).toBe(true);
    expect(isValidAadhaar('123456789012')).toBe(false); // first digit 1
    expect(isValidAadhaar('2345678901')).toBe(false); // too short
  });
});

describe('PAN format', () => {
  it('accepts holder-category letters and rejects the rest', () => {
    expect(isValidPan('ABCPE1234F')).toBe(true);
    expect(isValidPan('ABCCE1234F')).toBe(true);
    expect(isValidPan('ABCXE1234F')).toBe(false); // X is not a category
    expect(isValidPan('ABCPE12345')).toBe(false);
    expect(isValidPan('abcpe1234f')).toBe(false);
    expect(isValidPan('ABCPE1234FF')).toBe(false);
  });
});

describe('maskIdentifier', () => {
  it('keeps the last four, per type', () => {
    expect(maskIdentifier('aadhaar', '234567890124')).toBe('XXXX XXXX 0124');
    expect(maskIdentifier('pan', 'ABCPE1234F')).toBe('XXXXXX234F');
    expect(maskIdentifier('passport', 'L1234567')).toBe('XXXX4567');
    expect(maskIdentifier('insurance', 'POL/2024-998877')).toBe('XXX/XXXX-XX8877');
  });

  it('shows none of an identifier with four or fewer characters', () => {
    expect(maskIdentifier('other', 'AB12')).toBe('XXXX');
    expect(maskIdentifier('other', '1-2')).toBe('X-X');
  });
});

describe('extractPersonalDoc: Aadhaar', () => {
  const number = aadhaar();
  const text = `Government of India
Unique Identification Authority of India
Name: Asha Verma
DOB: 17/05/1990
${grouped(number)}
Address: 12 MG Road
Pune 411001`;

  it('reads the number, validates the checksum, and masks all but the last four digits', () => {
    const r = extractPersonalDoc(text);
    expect(r.doc_type).toBe('aadhaar');
    expect(r.identifier).toBe(number);
    expect(r.identifier_valid).toBe(true);
    expect(r.identifier_masked).toBe(`XXXX XXXX ${number.slice(8)}`);
    expect(r.holder_name).toBe('Asha Verma');
    expect(r.dob).toBe('1990-05-17'); // Indian issuer: day first
    expect(r.address).toBe('12 MG Road, Pune 411001');
  });

  it('has no expiry, and that is not a review reason', () => {
    const r = extractPersonalDoc(text);
    expect(r.expires_on).toBeNull();
    expect(r.needs_review).toBe(false);
    expect(r.review_reasons).toEqual([]);
  });

  it('drops a number that fails the Verhoeff checksum and says so', () => {
    const bad = number.slice(0, 11) + String((Number(number[11]) + 1) % 10);
    const r = extractPersonalDoc(text.replace(grouped(number), grouped(bad)));
    expect(r.doc_type).toBe('aadhaar');
    expect(r.identifier).toBeNull();
    expect(r.identifier_masked).toBeNull();
    expect(r.identifier_valid).toBe(false);
    expect(r.review_reasons).toContain('invalid_identifier');
    expect(r.needs_review).toBe(true);
  });

  it('does not take the tail of a 16-digit Virtual ID for the Aadhaar number', () => {
    const r = extractPersonalDoc(`Aadhaar\nName: Asha Verma\nVID: 9${aadhaar('2345678901')}${'0'.repeat(3)}`.replace(/\d{16}$/, '9123456789012345'));
    expect(r.identifier).toBeNull();
  });

  it('refuses to choose between two valid, different numbers', () => {
    const other = aadhaar('98765432109');
    const r = extractPersonalDoc(`${text}\n${grouped(other)}`);
    expect(r.identifier).toBeNull();
    expect(r.review_reasons).toContain('conflicting_identifier');
  });
});

describe('extractPersonalDoc: PAN', () => {
  const text = `INCOME TAX DEPARTMENT
GOVT. OF INDIA
Permanent Account Number
ABCPE1234F
Name
ASHA VERMA
Father's Name
RAJ VERMA
Date of Birth
17/05/1990`;

  it('finds the PAN, the holder (not the father) and the date of birth', () => {
    const r = extractPersonalDoc(text);
    expect(r.doc_type).toBe('pan');
    expect(r.identifier).toBe('ABCPE1234F');
    expect(r.identifier_valid).toBe(true);
    expect(r.identifier_masked).toBe('XXXXXX234F');
    expect(r.holder_name).toBe('ASHA VERMA');
    expect(r.dob).toBe('1990-05-17');
    expect(r.needs_review).toBe(false);
  });

  it('rejects a PAN-shaped string with an invalid category letter', () => {
    const r = extractPersonalDoc(text.replace('ABCPE1234F', 'ABCXE1234F'));
    expect(r.identifier).toBeNull();
    expect(r.review_reasons).toContain('invalid_identifier');
  });

  it('never reads a lowercase word as a PAN', () => {
    const r = extractPersonalDoc('Income Tax Department\nPermanent Account Number\nabcpe1234f');
    expect(r.identifier).toBeNull();
  });
});

describe('extractPersonalDoc: passport', () => {
  const text = `REPUBLIC OF INDIA
PASSPORT
Passport No: L1234567
Surname
VERMA
Given Names
ASHA
Date of Birth 17 May 1990
Date of Issue 12 Apr 2021
Date of Expiry 11 Apr 2031
Place of Issue PUNE`;

  it('reads every labeled field exactly and nothing else', () => {
    const r = extractPersonalDoc(text);
    expect(r.doc_type).toBe('passport');
    expect(r.identifier).toBe('L1234567');
    expect(r.identifier_valid).toBe(true);
    expect(r.identifier_masked).toBe('XXXX4567');
    expect(r.holder_name).toBe('ASHA VERMA');
    expect(r.dob).toBe('1990-05-17');
    expect(r.issued_on).toBe('2021-04-12');
    expect(r.expires_on).toBe('2031-04-11');
    expect(r.needs_review).toBe(false);
  });

  it('never computes an expiry from the issue date', () => {
    const r = extractPersonalDoc(text.replace('Date of Expiry 11 Apr 2031', ''));
    expect(r.issued_on).toBe('2021-04-12');
    expect(r.expires_on).toBeNull();
    expect(r.review_reasons).toContain('missing_expiry');
    expect(r.needs_review).toBe(true);
  });

  it('leaves an ambiguous numeric date null for a non-Indian-format issuer, with a reason', () => {
    const r = extractPersonalDoc('PASSPORT\nPassport No: X1234567\nName: Jo Smith\nDate of Expiry 03/04/2030');
    expect(r.expires_on).toBeNull();
    expect(r.review_reasons).toContain('ambiguous_date');
  });

  it('reads a numeric date once the document itself proves the order', () => {
    const dmy = extractPersonalDoc('PASSPORT\nPassport No: X1234567\nName: Jo Smith\nDate of Issue 25/12/2020\nDate of Expiry 03/04/2030');
    expect(dmy.expires_on).toBe('2030-04-03');
    const mdy = extractPersonalDoc('PASSPORT\nPassport No: X1234567\nName: Jo Smith\nDate of Issue 12/25/2020\nDate of Expiry 03/04/2030');
    expect(mdy.expires_on).toBe('2030-03-04');
    const both = extractPersonalDoc('PASSPORT\nPassport No: X1234567\nName: Jo Smith\nDate of Issue 25/12/2020\nDate of Birth 12/25/1990\nDate of Expiry 03/04/2030');
    expect(both.expires_on).toBeNull();
  });

  it('rejects impossible calendar dates instead of fixing them', () => {
    const r = extractPersonalDoc(text.replace('11 Apr 2031', '31 Apr 2031'));
    expect(r.expires_on).toBeNull();
    expect(r.review_reasons).toContain('missing_expiry');
  });

  it('nulls an expiry that is before the issue date', () => {
    const r = extractPersonalDoc(text.replace('11 Apr 2031', '11 Apr 2019'));
    expect(r.expires_on).toBeNull();
    expect(r.review_reasons).toContain('dates_out_of_order');
  });
});

describe('extractPersonalDoc: driving licence', () => {
  const text = `Driving Licence
Union of India
DL No: MH12 20110012345
Name: Asha Verma
Date of Issue: 03-08-2011
Valid Till: 02-08-2031`;

  it('reads an Indian licence number and day-first dates', () => {
    const r = extractPersonalDoc(text);
    expect(r.doc_type).toBe('driving_license');
    expect(r.identifier).toBe('MH1220110012345');
    expect(r.identifier_valid).toBe(true);
    expect(r.issued_on).toBe('2011-08-03');
    expect(r.expires_on).toBe('2031-08-02');
    expect(r.holder_name).toBe('Asha Verma');
  });

  it('does not choose between the transport and non-transport validity dates', () => {
    const r = extractPersonalDoc(`${text.replace('Valid Till: 02-08-2031', '')}\nValidity (NT) 02-08-2031\nValidity (TR) 02-08-2026`);
    expect(r.expires_on).toBeNull();
    expect(r.review_reasons).toContain('conflicting_dates');
    expect(r.needs_review).toBe(true);
  });
});

describe('extractPersonalDoc: insurance', () => {
  const text = `Star Health Insurance
Policy Number: SH/2024/998877
Policy Holder: Asha Verma
Premium: 12,000
Policy Period: 01/04/2024 to 31/03/2025`;

  it('reads the policy number and both ends of the printed period', () => {
    const r = extractPersonalDoc(text);
    expect(r.doc_type).toBe('insurance');
    expect(r.identifier).toBe('SH/2024/998877');
    expect(r.identifier_masked).toBe('XX/XXXX/XX8877');
    // 31/03/2025 can only be day-first, so the same document's 01/04/2024 is read the same way.
    expect(r.issued_on).toBe('2024-04-01');
    expect(r.expires_on).toBe('2025-03-31');
  });

  it('reads neither end of a period whose order nothing in the document proves', () => {
    const r = extractPersonalDoc(text.replace('01/04/2024 to 31/03/2025', '01/04/2024 to 02/05/2025'));
    expect(r.issued_on).toBeNull();
    expect(r.expires_on).toBeNull();
    expect(r.review_reasons).toContain('ambiguous_date');
    expect(r.needs_review).toBe(true);
  });

  it('reads the period when the dates are unambiguous', () => {
    const r = extractPersonalDoc(text.replace('01/04/2024 to 31/03/2025', '1 Apr 2024 to 31 Mar 2025'));
    expect(r.issued_on).toBe('2024-04-01');
    expect(r.expires_on).toBe('2025-03-31');
    expect(r.holder_name).toBe('Asha Verma');
    expect(r.needs_review).toBe(false);
  });
});

describe('extractPersonalDoc: certificate and unknowns', () => {
  it('detects a certificate and does not demand an expiry', () => {
    const r = extractPersonalDoc('Certificate of Completion\nThis is to certify that\nName: Asha Verma\nCertificate No: CERT-20418');
    expect(r.doc_type).toBe('certificate');
    expect(r.identifier).toBe('CERT-20418');
    expect(r.review_reasons).not.toContain('missing_expiry');
  });

  it('files unrecognized text as other and flags it, inventing nothing', () => {
    const r = extractPersonalDoc('Grocery list: milk, eggs, bread. Valid until further notice.');
    expect(r).toMatchObject({ doc_type: 'other', holder_name: null, identifier: null, issued_on: null, expires_on: null, dob: null, needs_review: true });
    expect(r.review_reasons).toContain('unrecognized_document_type');
  });

  it('handles empty and non-string input without throwing', () => {
    expect(extractPersonalDoc('')).toMatchObject({ doc_type: 'other', needs_review: true, review_reasons: ['no_readable_text', 'unrecognized_document_type'] });
    expect(extractPersonalDoc('   \n\t ').review_reasons).toContain('no_readable_text');
    expect(extractPersonalDoc(undefined as unknown as string).needs_review).toBe(true);
  });

  it('keeps the first labeled holder only when it is a plausible name', () => {
    const r = extractPersonalDoc('PASSPORT\nPassport No: X1234567\nName: 12345\nDate of Expiry 2031-04-11');
    expect(r.holder_name).toBeNull();
    expect(r.review_reasons).toContain('missing_holder_name');
    expect(r.expires_on).toBe('2031-04-11');
  });
});
