export type MrzFormat = 'TD1' | 'TD2' | 'TD3';
export type MrzOrientation = 'horizontal' | 'portrait' | 'unknown';
export type MrzSex = 'M' | 'F' | 'X' | null;
export type MrzDocumentType = 'passport' | 'identity_card' | 'other' | null;
export interface MrzCheckResults { documentNumber: boolean | null; birthDate: boolean | null; expiryDate: boolean | null; composite: boolean | null }
export type MrzReviewReason = 'invalid_length' | 'invalid_character' | 'invalid_check_digit' | 'ambiguous_orientation' | 'missing_field' | 'invalid_date';
export interface MrzResult { format: MrzFormat | null; orientation: MrzOrientation; documentCode: string | null; documentType: MrzDocumentType; documentNumber: string | null; issuingState: string | null; nationality: string | null; holderName: string | null; dateOfBirth: string | null; sex: MrzSex; dateOfExpiry: string | null; optionalData: string | null; checkDigits: MrzCheckResults; reviewReasons: MrzReviewReason[] }
export interface MrzParseOptions { referenceDate: string; orientation?: 'horizontal' | 'portrait' | 'auto' }

const SHAPES: Readonly<Record<MrzFormat, readonly [number, number]>> = { TD1: [3, 30], TD2: [2, 36], TD3: [2, 44] };
const ALLOWED = /^[A-Z0-9<]+$/;
const EMPTY_CHECKS = (): MrzCheckResults => ({ documentNumber: null, birthDate: null, expiryDate: null, composite: null });

function value(c: string): number { if (c === '<') return 0; if (c >= '0' && c <= '9') return c.charCodeAt(0) - 48; return c.charCodeAt(0) - 55; }
export function icao731CheckDigit(input: string): number { let total = 0; for (let i = 0; i < input.length; i++) total += value(input[i]) * [7, 3, 1][i % 3]; return total % 10 }
export function validateIcao731(input: string, checkDigit: string): boolean { return /^[A-Z0-9<]*$/.test(input) && /^\d$/.test(checkDigit) && icao731CheckDigit(input) === Number(checkDigit) }

function cleanLine(line: string): string { return line.normalize('NFC').replace(/[ \t]/g, '<').toUpperCase() }
function shape(lines: string[], format: MrzFormat): boolean { const [n, len] = SHAPES[format]; return lines.length === n && lines.every((x) => x.length === len) }
function formatOf(lines: string[]): MrzFormat | null { for (const f of ['TD1', 'TD2', 'TD3'] as const) if (shape(lines, f)) return f; return null }
function plausible(lines: string[], format: MrzFormat): boolean {
  if (!shape(lines, format) || lines.some((x) => !ALLOWED.test(x))) return false;
  return /^[IPACV][A-Z0-9<]/.test(lines[0]) && /^[A-Z0-9<]{3}$/.test(lines[0].slice(2, 5)) && /^[0-9<]{6}\d[MFX<][0-9<]{6}\d[A-Z<]{3}/.test(lines[1]);
}
function transpose(lines: string[], reverseRows: boolean, reverseCols: boolean): string[] | null {
  const rows = reverseRows ? [...lines].reverse() : lines;
  if (!rows.length || new Set(rows.map((x) => x.length)).size !== 1) return null;
  const width = rows[0].length; const out: string[] = [];
  for (let c = 0; c < width; c++) { let s = ''; for (let r = 0; r < rows.length; r++) s += rows[r][reverseCols ? width - c - 1 : c]; out.push(s) }
  return out;
}
/** Returns a portrait transposition only when exactly one supported interpretation is plausible. */
export function normalizePortraitMrz(input: string | string[]): string[] | null {
  const raw = (Array.isArray(input) ? input : input.split(/\r?\n/)).map(cleanLine).filter(Boolean);
  const candidates: string[][] = [];
  for (const rr of [false, true]) for (const rc of [false, true]) { const t = transpose(raw, rr, rc); if (t && formatOf(t) && plausible(t, formatOf(t)!)) candidates.push(t) }
  const unique = candidates.filter((x, i) => candidates.findIndex((y) => y.join('\n') === x.join('\n')) === i);
  return unique.length === 1 ? unique[0] : null;
}

function isoDate(raw: string, reference: string, expiry: boolean): string | null {
  if (!/^\d{6}$/.test(raw) || raw.includes('<')) return null;
  const yy = Number(raw.slice(0, 2)), mm = Number(raw.slice(2, 4)), dd = Number(raw.slice(4));
  const ref = new Date(`${reference}T00:00:00Z`); if (Number.isNaN(ref.getTime())) return null;
  const candidates: string[] = []; const base = Math.floor(ref.getUTCFullYear() / 100) * 100;
  for (const century of [base - 100, base, base + 100]) { const y = century + yy; const d = new Date(Date.UTC(y, mm - 1, dd)); if (d.getUTCFullYear() === y && d.getUTCMonth() === mm - 1 && d.getUTCDate() === dd) candidates.push(`${y.toString().padStart(4, '0')}-${raw.slice(2, 4)}-${raw.slice(4)}`) }
  if (expiry) { const cutoff = new Date(Date.UTC(ref.getUTCFullYear() - 20, ref.getUTCMonth(), ref.getUTCDate())); return candidates.find((x) => new Date(`${x}T00:00:00Z`) >= cutoff) ?? null }
  return candidates.find((x) => new Date(`${x}T00:00:00Z`) <= ref) ?? null;
}
function nullableField(v: string): string | null { return v.includes('<') || v === '' ? null : v }
function nameField(v: string): string | null { const n = v.split('<<').map((x) => x.replace(/<+/g, ' ').trim()).filter(Boolean).join(' '); return n || null }

export function parseMrz(input: string | string[], options: MrzParseOptions): MrzResult {
  const requested = options.orientation ?? 'auto';
  const original = (Array.isArray(input) ? input : input.split(/\r?\n/)).map(cleanLine).filter(Boolean);
  let lines = original; let orientation: MrzOrientation = requested === 'portrait' ? 'portrait' : 'horizontal';
  let format = formatOf(lines);
  const reasons: MrzReviewReason[] = []; const checks: MrzCheckResults = EMPTY_CHECKS();
  if (requested !== 'horizontal' && !format) { const normalized = normalizePortraitMrz(original); if (normalized) { lines = normalized; format = formatOf(lines); orientation = 'portrait' } else if (requested === 'portrait' || requested === 'auto') { reasons.push('ambiguous_orientation'); orientation = requested === 'portrait' ? 'portrait' : 'unknown' } }
  if (!format) return { format: null, orientation, documentCode: null, documentType: null, documentNumber: null, issuingState: null, nationality: null, holderName: null, dateOfBirth: null, sex: null, dateOfExpiry: null, optionalData: null, checkDigits: checks, reviewReasons: [...new Set([...reasons, 'invalid_length' as MrzReviewReason])] };
  if (lines.some((x) => !ALLOWED.test(x))) reasons.push('invalid_character');
  const [a, b, nameLine] = lines; const line2 = b;
  const holderRaw = format === 'TD1' ? (nameLine ?? '') : a.slice(15);
  const code = nullableField(a.slice(0, 2));
  const docType: MrzDocumentType = code?.startsWith('P') ? 'passport' : code?.startsWith('I') ? 'identity_card' : code ? 'other' : null;
  const docRaw = a.slice(5, 14); checks.documentNumber = validateIcao731(docRaw, a[14]);
  const birthRaw = line2.slice(0, 6); checks.birthDate = validateIcao731(birthRaw, line2[6]);
  const expiryRaw = line2.slice(8, 14); checks.expiryDate = validateIcao731(expiryRaw, line2[14]);
  const compositeInput = a.slice(5, 15) + a.slice(15) + birthRaw + line2[6] + expiryRaw + line2[14] + line2.slice(18, line2.length - 1);
  checks.composite = validateIcao731(compositeInput, line2[line2.length - 1]);
  if ([checks.documentNumber, checks.birthDate, checks.expiryDate, checks.composite].some((x) => x === false)) reasons.push('invalid_check_digit');
  const dob = checks.birthDate ? isoDate(birthRaw, options.referenceDate, false) : null; const expiry = checks.expiryDate ? isoDate(expiryRaw, options.referenceDate, true) : null;
  if ((checks.birthDate && !dob) || (checks.expiryDate && !expiry)) reasons.push('invalid_date');
  const docNumber = checks.documentNumber ? nullableField(docRaw) : null;
  const issuing = nullableField(a.slice(2, 5)); const nationality = nullableField(line2.slice(15, 18));
  const sexChar = line2[7]; const sex: MrzSex = sexChar === 'M' || sexChar === 'F' ? sexChar : sexChar === '<' ? null : 'X';
  if (!code || !docNumber || !issuing || !nationality || !nameField(holderRaw)) reasons.push('missing_field');
  return { format, orientation, documentCode: code, documentType: docType, documentNumber: docNumber, issuingState: issuing, nationality, holderName: nameField(holderRaw), dateOfBirth: dob, sex, dateOfExpiry: expiry, optionalData: nullableField(format === 'TD1' ? a.slice(15) + line2.slice(18, line2.length - 1) : line2.slice(18, line2.length - 1)), checkDigits: checks, reviewReasons: [...new Set(reasons)] };
}
