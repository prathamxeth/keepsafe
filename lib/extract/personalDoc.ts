// Deterministic reader for personal documents (Aadhaar, PAN, passport, driving licence, insurance
// policy, certificate). Pure: text in, fields out, no clock, no I/O, no model.
//
// Zero invention. A field is filled only when it is printed next to a label this module recognizes,
// and only when the printed value is unambiguous. Everything else is `null` and the result carries
// `needs_review: true` with the reasons. In particular:
//   - a date is never inferred from an unlabeled number or from "typical" validity periods;
//   - a numeric date such as 03/04/2030 is day-first only for Indian documents, whose issuers print
//     DD/MM/YYYY, or when the document itself proves the order (another date such as 25/12/2030);
//   - conflicting values (two different expiry dates, two different valid ID numbers) give `null`;
//   - an ID number that fails its format or checksum (PAN pattern, Aadhaar Verhoeff) is dropped.
// The full identifier and the date of birth are returned for the encrypted record only. The
// plaintext columns get `identifier_masked`, which keeps the last four characters.
import { parseDateOnly } from '../deadlines';

export const PERSONAL_DOC_TYPES = ['aadhaar', 'pan', 'passport', 'driving_license', 'insurance', 'certificate', 'other'] as const;
export type PersonalDocType = (typeof PERSONAL_DOC_TYPES)[number];

export const PERSONAL_DOC_REVIEW_REASONS = [
  'no_readable_text',
  'unrecognized_document_type',
  'missing_holder_name',
  'missing_identifier',
  'invalid_identifier',
  'conflicting_identifier',
  'missing_expiry',
  'conflicting_dates',
  'ambiguous_date',
  'dates_out_of_order',
] as const;
export type PersonalDocReviewReason = (typeof PERSONAL_DOC_REVIEW_REASONS)[number];

export interface PersonalDocExtraction {
  doc_type: PersonalDocType;
  holder_name: string | null;
  /** The full ID number. For the encrypted record only: never log it or store it in plaintext. */
  identifier: string | null;
  /** Last four characters visible, for example 'XXXX XXXX 1234'. Safe for plaintext columns. */
  identifier_masked: string | null;
  /** True or false when a format or checksum exists for this type, null when none does. */
  identifier_valid: boolean | null;
  /** Date of birth, for the encrypted record only. */
  dob: string | null;
  /** The address as printed, for the encrypted record only. */
  address: string | null;
  issued_on: string | null;
  expires_on: string | null;
  needs_review: boolean;
  review_reasons: PersonalDocReviewReason[];
}

/** Types whose documents carry an expiry date, so a missing one needs review. */
const EXPIRING: ReadonlySet<PersonalDocType> = new Set(['passport', 'driving_license', 'insurance']);
/** Types that normally have an identifier on them. */
const HAS_IDENTIFIER: ReadonlySet<PersonalDocType> = new Set(['aadhaar', 'pan', 'passport', 'driving_license', 'insurance']);
/** Issuers that print numeric dates as DD/MM/YYYY. */
const DAY_FIRST_ISSUERS: ReadonlySet<PersonalDocType> = new Set(['aadhaar', 'pan', 'driving_license']);

// ---------------------------------------------------------------------------------------------
// Verhoeff checksum (used by Aadhaar) and PAN format
// ---------------------------------------------------------------------------------------------

const V_D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
] as const;
const V_P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
] as const;
const V_INV = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9] as const;

/** True when `digits` (digits only, check digit last) satisfies the Verhoeff checksum. */
export function verhoeffValid(digits: string): boolean {
  if (!/^\d+$/.test(digits)) return false;
  let c = 0;
  const reversed = [...digits].reverse();
  for (let i = 0; i < reversed.length; i++) c = V_D[c][V_P[i % 8][Number(reversed[i])]];
  return c === 0;
}

/** The Verhoeff check digit to append to `payload` (digits only). Exported for tests and tooling. */
export function verhoeffCheckDigit(payload: string): string {
  if (!/^\d*$/.test(payload)) throw new RangeError('payload must be digits only');
  let c = 0;
  const reversed = [...payload].reverse();
  for (let i = 0; i < reversed.length; i++) c = V_D[c][V_P[(i + 1) % 8][Number(reversed[i])]];
  return String(V_INV[c]);
}

/** A 12-digit Aadhaar number: first digit 2 to 9, Verhoeff checksum. */
export function isValidAadhaar(digits: string): boolean {
  return /^[2-9]\d{11}$/.test(digits) && verhoeffValid(digits);
}

/**
 * PAN: five letters, four digits, one letter. The fourth letter is the holder category
 * (A association, B body of individuals, C company, F firm, G government, H HUF, J artificial
 * juridical person, L local authority, P person, T trust).
 */
export function isValidPan(pan: string): boolean {
  return /^[A-Z]{3}[ABCFGHJLPT][A-Z]\d{4}[A-Z]$/.test(pan);
}

const INDIAN_DL = /^[A-Z]{2}\d{2}(?:19|20)\d{2}\d{7}$/;

/**
 * Keeps the last four letters and digits and masks the earlier ones. Separators are kept. An
 * identifier of four or fewer characters would be shown whole, so all of it is masked instead.
 */
export function maskIdentifier(type: PersonalDocType, identifier: string): string {
  if (type === 'aadhaar' && /^\d{12}$/.test(identifier)) return `XXXX XXXX ${identifier.slice(8)}`;
  const chars = [...identifier];
  const total = chars.filter((c) => /[A-Za-z0-9]/.test(c)).length;
  if (total <= 4) return chars.map((c) => (/[A-Za-z0-9]/.test(c) ? 'X' : c)).join('');
  let kept = 0;
  const out: string[] = [];
  for (let i = chars.length - 1; i >= 0; i--) {
    if (!/[A-Za-z0-9]/.test(chars[i])) out.push(chars[i]);
    else if (kept < 4) {
      out.push(chars[i]);
      kept++;
    } else out.push('X');
  }
  return out.reverse().join('');
}

// ---------------------------------------------------------------------------------------------
// Text handling
// ---------------------------------------------------------------------------------------------

function normalize(text: string): string {
  return text
    .normalize('NFC')
    .replace(/\r\n?|\f|\v|\u2028|\u2029/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000E-\u001F\u007F]/g, '')
    .replace(/[^\S\n]+/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .join('\n');
}

const MONTHS: Readonly<Record<string, number>> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11,
  dec: 12, december: 12,
};

// One date token, in any of the supported shapes. Used inside larger patterns.
const DATE_SRC =
  '(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2}\\s?[/.\\-]\\s?\\d{1,2}\\s?[/.\\-]\\s?\\d{4}|\\d{1,2}(?:st|nd|rd|th)?[ \\-][A-Za-z]{3,9}\\.?,?[ \\-]\\d{4}|[A-Za-z]{3,9}\\.? \\d{1,2}(?:st|nd|rd|th)?,? \\d{4})';

type DateOrder = 'dmy' | 'mdy' | 'conflict' | 'unknown';

const NUMERIC_DATE = /(?<!\d)(\d{1,2})\s?[/.-]\s?(\d{1,2})\s?[/.-]\s?(\d{4})(?!\d)/g;

/** Reads the order of numeric dates from the document itself, when it proves one. */
function detectOrder(text: string): DateOrder {
  let dmy = false;
  let mdy = false;
  for (const m of text.matchAll(NUMERIC_DATE)) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a > 12 && b <= 12) dmy = true;
    if (b > 12 && a <= 12) mdy = true;
  }
  if (dmy && mdy) return 'conflict';
  return dmy ? 'dmy' : mdy ? 'mdy' : 'unknown';
}

interface ParsedDate {
  iso: string | null;
  /** True when the value could not be read without guessing the day/month order. */
  ambiguous: boolean;
}

function validIso(y: number, m: number, d: number): string | null {
  if (y < 1900 || y > 2100) return null;
  const iso = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return parseDateOnly(iso) === null ? null : iso;
}

function parseDateToken(token: string, order: DateOrder, dayFirstDefault: boolean): ParsedDate {
  const t = token.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (m) return { iso: validIso(Number(m[1]), Number(m[2]), Number(m[3])), ambiguous: false };

  m = /^(\d{1,2})\s?[/.-]\s?(\d{1,2})\s?[/.-]\s?(\d{4})$/.exec(t);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const y = Number(m[3]);
    if (a === b) return { iso: validIso(y, a, b), ambiguous: false };
    if (a > 12) return { iso: validIso(y, b, a), ambiguous: false }; // first part cannot be a month
    if (b > 12) return { iso: validIso(y, a, b), ambiguous: false }; // second part cannot be a month
    if (order === 'dmy' || (order === 'unknown' && dayFirstDefault)) return { iso: validIso(y, b, a), ambiguous: false };
    if (order === 'mdy') return { iso: validIso(y, a, b), ambiguous: false };
    return { iso: null, ambiguous: true };
  }

  m = /^(\d{1,2})(?:st|nd|rd|th)?[ -]([A-Za-z]{3,9})\.?,?[ -](\d{4})$/.exec(t);
  if (m) {
    const month = MONTHS[m[2].toLowerCase()];
    return { iso: month === undefined ? null : validIso(Number(m[3]), month, Number(m[1])), ambiguous: false };
  }

  m = /^([A-Za-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})$/.exec(t);
  if (m) {
    const month = MONTHS[m[1].toLowerCase()];
    return { iso: month === undefined ? null : validIso(Number(m[3]), month, Number(m[2])), ambiguous: false };
  }
  return { iso: null, ambiguous: false };
}

// ---------------------------------------------------------------------------------------------
// Document type
// ---------------------------------------------------------------------------------------------

type Scored = Exclude<PersonalDocType, 'other'>;
const PRIORITY: readonly Scored[] = ['aadhaar', 'pan', 'passport', 'driving_license', 'insurance', 'certificate'];

function score(text: string): Record<Scored, number> {
  const has = (re: RegExp): number => (re.test(text) ? 1 : 0);
  return {
    aadhaar:
      2 * has(/aadh?a+r/i) + 2 * has(/\buidai\b/i) + 2 * has(/unique identification authority/i) +
      // A twelve-digit 4-4-4 number only counts when it passes the checksum.
      ([...text.matchAll(/(?<!\d[ -]?)([2-9]\d{3})[ -](\d{4})[ -](\d{4})(?![ -]?\d)/g)].some((m) => verhoeffValid(m[1] + m[2] + m[3])) ? 1 : 0),
    pan:
      2 * has(/income\s*tax\s*department/i) + 2 * has(/permanent\s*account\s*number/i) +
      ([...text.matchAll(/(?<![A-Z0-9])[A-Z]{5}\d{4}[A-Z](?![A-Z0-9])/g)].some((m) => isValidPan(m[0])) ? 1 : 0),
    passport: 2 * has(/\bpassport\b/i) + 2 * has(/\bpassport\s*(?:no|number|#)/i) + has(/\bplace of issue\b/i) + has(/republic of india/i) * has(/\bpassport\b/i),
    driving_license:
      3 * has(/driv(?:ing|er'?s?)\s+licen[cs]e/i) + 2 * has(/\bDL\s*(?:no|number|#)/i) + has(/\btransport\b/i) * has(/licen[cs]e/i),
    insurance:
      has(/\binsurance\b/i) + 2 * has(/\bpolicy\s*(?:no|number|#)/i) + has(/\bpolicy\s*(?:period|holder)\b/i) + has(/\binsured\b/i) + has(/\bpremium\b/i),
    certificate: 2 * has(/\bcertificate\b/i) + 2 * has(/this is to certify/i),
  };
}

function detectType(text: string): PersonalDocType {
  const s = score(text);
  let best: PersonalDocType = 'other';
  let bestScore = 0;
  for (const type of PRIORITY) {
    const need = type === 'insurance' ? 3 : 2;
    if (s[type] >= need && s[type] > bestScore) {
      best = type;
      bestScore = s[type];
    }
  }
  return best;
}

// ---------------------------------------------------------------------------------------------
// Identifier
// ---------------------------------------------------------------------------------------------

interface IdentifierResult {
  identifier: string | null;
  valid: boolean | null;
  reason: PersonalDocReviewReason | null;
}

const NONE: IdentifierResult = { identifier: null, valid: null, reason: null };

/** Picks the one distinct value, or reports a conflict when there are several. */
function single(values: string[]): { value: string | null; conflict: boolean } {
  const distinct = [...new Set(values)];
  return distinct.length === 1 ? { value: distinct[0], conflict: false } : { value: null, conflict: distinct.length > 1 };
}

function labeledIdentifier(text: string, label: RegExp, shape: RegExp): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(new RegExp(label.source + String.raw`[:.\s#-]{0,6}(` + shape.source + ')', 'gi'))) out.push(m[1].toUpperCase());
  return out;
}

function findIdentifier(type: PersonalDocType, text: string): IdentifierResult {
  if (type === 'aadhaar') {
    // Not part of a longer digit run, so the first three groups of a 16-digit VID never match.
    const candidates = [...text.matchAll(/(?<!\d[ -]?)([2-9]\d{3})[ -]?(\d{4})[ -]?(\d{4})(?![ -]?\d)/g)].map((m) => m[1] + m[2] + m[3]);
    if (candidates.length === 0) return NONE;
    const valid = candidates.filter(isValidAadhaar);
    if (valid.length === 0) return { identifier: null, valid: false, reason: 'invalid_identifier' };
    const one = single(valid);
    return one.conflict ? { identifier: null, valid: null, reason: 'conflicting_identifier' } : { identifier: one.value, valid: true, reason: null };
  }
  if (type === 'pan') {
    // PAN is printed in capitals, so the match is case-sensitive: lowercase words are never a PAN.
    const candidates = [...text.matchAll(/(?<![A-Z0-9])[A-Z]{5}\d{4}[A-Z](?![A-Z0-9])/g)].map((m) => m[0]);
    if (candidates.length === 0) return NONE;
    const valid = candidates.filter(isValidPan);
    if (valid.length === 0) return { identifier: null, valid: false, reason: 'invalid_identifier' };
    const one = single(valid);
    return one.conflict ? { identifier: null, valid: null, reason: 'conflicting_identifier' } : { identifier: one.value, valid: true, reason: null };
  }
  if (type === 'passport') {
    const found = single(labeledIdentifier(text, /\bpassport\s*(?:no|number|#)\.?/, /[A-Z0-9]{6,9}(?![A-Za-z0-9])/).filter((v) => /\d/.test(v)));
    if (found.conflict) return { identifier: null, valid: null, reason: 'conflicting_identifier' };
    if (found.value === null) return NONE;
    return { identifier: found.value, valid: /^[A-Z]\d{7}$/.test(found.value) ? true : null, reason: null };
  }
  if (type === 'driving_license') {
    const raw = labeledIdentifier(text, /\b(?:DL|driving\s*licen[cs]e|licen[cs]e)\s*(?:no|number|#)\.?/, /[A-Z]{2}[ -]?\d{2}[ -]?\d{4,11}|[A-Z0-9-]{8,20}/);
    const found = single(raw.map((v) => v.replace(/[ -]/g, '')).filter((v) => /\d/.test(v)));
    if (found.conflict) return { identifier: null, valid: null, reason: 'conflicting_identifier' };
    if (found.value === null) return NONE;
    return { identifier: found.value, valid: INDIAN_DL.test(found.value) ? true : null, reason: null };
  }
  if (type === 'insurance' || type === 'certificate') {
    const label = type === 'insurance' ? /\bpolicy\s*(?:no|number|#)\.?/ : /\bcertificate\s*(?:no|number|#)\.?/;
    const found = single(labeledIdentifier(text, label, /[A-Z0-9][A-Z0-9/-]{4,24}/).filter((v) => /\d/.test(v)));
    if (found.conflict) return { identifier: null, valid: null, reason: 'conflicting_identifier' };
    return found.value === null ? NONE : { identifier: found.value, valid: null, reason: null };
  }
  return NONE;
}

// ---------------------------------------------------------------------------------------------
// Holder name and address
// ---------------------------------------------------------------------------------------------

// Anchored at the start of a line, so "Father's Name" and "Spouse Name" can never match "Name".
const NAME_LABEL =
  /^(?:name(?:\s+of\s+(?:the\s+)?(?:card\s*)?(?:holder|insured|policy\s*holder|candidate))?|(?:card\s*)?holder'?s?\s+name|insured(?:\s+name)?|policy\s*holder(?:\s+name)?)\s*(?:[:\-]\s*(.*))?$/i;
const SURNAME_LABEL = /^surname\s*(?:[:\-]\s*(.*))?$/i;
const GIVEN_LABEL = /^given\s+names?(?:\s*\([^)]*\))?\s*(?:[:\-]\s*(.*))?$/i;
// Where a name ends when another label follows it on the same line.
const NAME_STOP = /\s+(?:date|dob|d\.o\.b|sex|gender|address|father|mother|spouse|husband|nationality|place|passport|policy|no\b|number|pan\b|aadhaar|valid|issue|expiry)\b.*$/i;
const NAME_SHAPE = /^[A-Za-z][A-Za-z .'’-]{1,59}$/;
const NOT_A_NAME = /\b(?:date|birth|address|number|card|department|government|india|income|tax|signature|male|female|authority|passport|licen[cs]e|insurance|policy|certificate)\b/i;

function cleanName(value: string): string | null {
  const v = value.replace(NAME_STOP, '').replace(/\s+/g, ' ').trim().replace(/[.,;:-]+$/, '');
  return NAME_SHAPE.test(v) && !NOT_A_NAME.test(v) ? v : null;
}

/** The value after a label on the same line, or the next non-empty line when the label stands alone. */
function labeledValue(lines: string[], label: RegExp): string | null {
  for (let i = 0; i < lines.length; i++) {
    const m = label.exec(lines[i]);
    if (!m) continue;
    const same = (m[1] ?? '').trim();
    if (same !== '') {
      const name = cleanName(same);
      if (name !== null) return name;
      continue;
    }
    for (let j = i + 1; j < Math.min(lines.length, i + 3); j++) {
      if (lines[j] === '') continue;
      const name = cleanName(lines[j]);
      if (name !== null) return name;
      break;
    }
  }
  return null;
}

function findHolder(type: PersonalDocType, lines: string[]): string | null {
  if (type === 'passport') {
    const surname = labeledValue(lines, SURNAME_LABEL);
    const given = labeledValue(lines, GIVEN_LABEL);
    if (surname !== null && given !== null) return `${given} ${surname}`;
  }
  return labeledValue(lines, NAME_LABEL);
}

function findAddress(lines: string[]): string | null {
  for (let i = 0; i < lines.length; i++) {
    const m = /^address\s*[:\-]\s*(.*)$/i.exec(lines[i]);
    if (!m) continue;
    const parts: string[] = m[1].trim() === '' ? [] : [m[1].trim()];
    for (let j = i + 1; j < lines.length && parts.length < 4; j++) {
      // Stop at a blank line or the next "Label:" line.
      if (lines[j] === '' || /^[A-Za-z][A-Za-z .'/()-]{1,30}\s*:/.test(lines[j])) break;
      parts.push(lines[j]);
    }
    const address = parts.join(', ').replace(/\s+/g, ' ').trim();
    if (address.length >= 6 && address.length <= 300) return address;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------------------------

const EXPIRY_LABEL =
  /(?:date\s+of\s+expiry|expiry\s*date|date\s+of\s+expiration|expiration\s*date|expires?(?:\s+on)?|valid\s*(?:until|till|upto|up\s+to|through|thru)|validity(?:\s*\([A-Za-z-]{1,12}\))?|policy\s+(?:end|expiry)\s*date|renewal\s+due(?:\s+on)?)/gi;
const ISSUE_LABEL = /(?:date\s+of\s+issue|issue\s*date|date\s+of\s+issuance|issued(?:\s+on)?|effective\s*date|policy\s+start\s*date|start\s*date)/gi;
const DOB_LABEL = /(?:date\s+of\s+birth|\bd\.?o\.?b\.?|birth\s*date)/gi;
const ANY_LABEL = /(?:date\s+of\s+(?:expiry|expiration|issue|issuance|birth)|(?:expiry|expiration|issue|start|effective|birth)\s*date|\bexpires?\b|\bvalid\b|\bvalidity\b|\bissued\b|\bd\.?o\.?b\b|\bpolicy\s+(?:end|expiry|start))/i;
const PERIOD = new RegExp(String.raw`(?:from|period[^\n]{0,40}?|valid(?:ity)?[^\n]{0,20}?)\s*(${DATE_SRC})\s*(?:to|till|until|through|thru|-|–)\s*(${DATE_SRC})`, 'i');

interface Labeled {
  tokens: string[];
}

/** The first date token after each occurrence of `label`, stopping at the next label. */
function labeledDates(text: string, label: RegExp): Labeled {
  const tokens: string[] = [];
  for (const m of text.matchAll(label)) {
    const start = (m.index ?? 0) + m[0].length;
    let window = text.slice(start, start + 70);
    const next = ANY_LABEL.exec(window);
    if (next !== null) window = window.slice(0, next.index);
    const found = new RegExp(DATE_SRC).exec(window);
    if (found !== null) tokens.push(found[0]);
  }
  return { tokens };
}

interface DateFields {
  issued_on: string | null;
  expires_on: string | null;
  dob: string | null;
  reasons: PersonalDocReviewReason[];
}

function readDates(type: PersonalDocType, text: string): DateFields {
  const reasons: PersonalDocReviewReason[] = [];
  const order = detectOrder(text);
  const dayFirst = DAY_FIRST_ISSUERS.has(type);
  const read = (token: string): string | null => {
    const parsed = parseDateToken(token, order, dayFirst);
    if (parsed.ambiguous && !reasons.includes('ambiguous_date')) reasons.push('ambiguous_date');
    return parsed.iso;
  };
  /** One value, or null when the labeled dates disagree. */
  const resolve = (tokens: string[]): string | null => {
    const values = [...new Set(tokens.map(read).filter((v): v is string => v !== null))];
    if (values.length > 1) {
      if (!reasons.includes('conflicting_dates')) reasons.push('conflicting_dates');
      return null;
    }
    return values[0] ?? null;
  };

  let issued = resolve(labeledDates(text, ISSUE_LABEL).tokens);
  let expires = resolve(labeledDates(text, EXPIRY_LABEL).tokens);

  // "Policy period 01/04/2024 to 31/03/2025": the two ends are printed, so both are read.
  if (type === 'insurance' || type === 'certificate' || type === 'driving_license' || type === 'passport') {
    const period = PERIOD.exec(text);
    if (period !== null) {
      const start = read(period[1]);
      const end = read(period[2]);
      if (issued === null && start !== null) issued = start;
      if (expires === null && end !== null) expires = end;
    }
  }

  const dob = resolve(labeledDates(text, DOB_LABEL).tokens);
  if (issued !== null && expires !== null && expires < issued) {
    reasons.push('dates_out_of_order');
    expires = null;
  }
  return { issued_on: issued, expires_on: expires, dob, reasons };
}

// ---------------------------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------------------------

export interface ExtractOptions {
  /** The type the user chose. It replaces detection, and the type-specific readers run under it. */
  docType?: PersonalDocType;
}

/** Reads a personal document from its extracted text. Never throws; never guesses. */
export function extractPersonalDoc(rawText: string, options: ExtractOptions = {}): PersonalDocExtraction {
  const text = normalize(typeof rawText === 'string' ? rawText : '');
  const reasons: PersonalDocReviewReason[] = [];
  const add = (r: PersonalDocReviewReason): void => {
    if (!reasons.includes(r)) reasons.push(r);
  };

  if (text.replace(/\s/g, '') === '') {
    return {
      doc_type: options.docType ?? 'other', holder_name: null, identifier: null, identifier_masked: null, identifier_valid: null, dob: null, address: null,
      issued_on: null, expires_on: null, needs_review: true,
      review_reasons: options.docType === undefined ? ['no_readable_text', 'unrecognized_document_type'] : ['no_readable_text'],
    };
  }

  const lines = text.split('\n');
  const type = options.docType ?? detectType(text);
  if (options.docType === undefined && type === 'other') add('unrecognized_document_type');

  const holder_name = findHolder(type, lines);
  if (holder_name === null) add('missing_holder_name');

  const id = findIdentifier(type, text);
  if (id.reason !== null) add(id.reason);
  else if (id.identifier === null && HAS_IDENTIFIER.has(type)) add('missing_identifier');

  const dates = readDates(type, text);
  for (const r of dates.reasons) add(r);
  if (dates.expires_on === null && EXPIRING.has(type) && !reasons.includes('conflicting_dates') && !reasons.includes('ambiguous_date') && !reasons.includes('dates_out_of_order')) {
    add('missing_expiry');
  }

  return {
    doc_type: type,
    holder_name,
    identifier: id.identifier,
    identifier_masked: id.identifier === null ? null : maskIdentifier(type, id.identifier),
    identifier_valid: id.valid,
    dob: dates.dob,
    address: findAddress(lines),
    issued_on: dates.issued_on,
    expires_on: dates.expires_on,
    needs_review: reasons.length > 0,
    review_reasons: reasons,
  };
}
