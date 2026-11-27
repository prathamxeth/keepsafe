import type { MrzFormat } from '@/lib/extract/mrz';

export type ChecksumAlgorithm = 'luhn' | 'verhoeff' | 'modulo-11' | 'icao-7-3-1' | 'spanish-dni-nie' | 'dutch-11-proef';
export type CountryDocType = 'passport' | 'national_id' | 'tax_id' | 'driver_license' | 'residence_permit';
export interface IdentifierRule { normalize: (input: string) => string; pattern: RegExp; minLength: number; maxLength: number; checksum: ChecksumAlgorithm | null; applies: boolean; validate: (normalized: string) => boolean }
export interface CountryDocSpec { countryCode: string; docType: CountryDocType; displayName: string; availability: 'issued' | 'not_universal' | 'unavailable'; identifier: IdentifierRule | null; mrzFormats: readonly MrzFormat[] }

export function luhnValid(input: string): boolean { if (!/^\d+$/.test(input) || !input.length) return false; let sum = 0; let double = false; for (let i = input.length - 1; i >= 0; i--) { let n = Number(input[i]); if (double) { n *= 2; if (n > 9) n -= 9 } sum += n; double = !double } return sum % 10 === 0 }
const VD = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]] as const;
const VP = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]] as const;
export function verhoeffValid(input: string): boolean { if (!/^\d+$/.test(input)) return false; let c = 0; [...input].reverse().forEach((x, i) => { c = VD[c][VP[i % 8][Number(x)]] }); return c === 0 }
export function modulo11Valid(input: string): boolean { if (!/^\d+$/.test(input) || input.length < 2) return false; let sum = 0; for (let i = 0; i < input.length - 1; i++) sum += Number(input[i]) * (input.length - i); return (11 - (sum % 11)) % 11 === Number(input.at(-1)) }
export function icao731Valid(input: string, checkDigit: string): boolean { if (!/^[A-Z0-9<]*$/.test(input) || !/^\d$/.test(checkDigit)) return false; const v = (c: string) => c === '<' ? 0 : /\d/.test(c) ? Number(c) : c.charCodeAt(0) - 55; let sum = 0; [...input].forEach((c, i) => { sum += v(c) * [7, 3, 1][i % 3] }); return sum % 10 === Number(checkDigit) }
export function spanishDniNieValid(raw: string): boolean { const input = raw.toUpperCase(); const m = /^(\d{8}|[XYZ]\d{7})([A-Z])$/.exec(input); if (!m) return false; const number = m[1].replace(/^X/, '0').replace(/^Y/, '1').replace(/^Z/, '2'); return 'TRWAGMYFPDXBNJZSQVHLCKE'[Number(number) % 23] === m[2] }
export function dutch11ProefValid(input: string): boolean { if (!/^\d{9}$/.test(input)) return false; let sum = 0; for (let i = 0; i < 9; i++) sum += Number(input[i]) * (9 - i); return sum % 11 === 0 }
export const isValidLuhn = luhnValid;
export const isValidVerhoeff = verhoeffValid;
export const isValidModulo11 = modulo11Valid;
export const isValidSpanishDniNie = spanishDniNieValid;
export const isValidDutch11Proef = dutch11ProefValid;
export function icao731CheckDigit(input: string): number { if (!/^[A-Z0-9<]*$/.test(input)) return NaN; const v = (c: string) => c === '<' ? 0 : /\d/.test(c) ? Number(c) : c.charCodeAt(0) - 55; return [...input].reduce((sum, c, i) => sum + v(c) * [7, 3, 1][i % 3], 0) % 10 }

// Common declaration helpers keep country-specific policy in data rather than parser branches.
const norm = (s: string) => s.toUpperCase().replace(/[\s-]/g, '');
function rule(pattern: RegExp, minLength: number, maxLength: number, checksum: ChecksumAlgorithm | null, check: (s: string) => boolean, normalize = norm): IdentifierRule { return Object.freeze({ normalize, pattern, minLength, maxLength, checksum, applies: checksum !== null, validate: (s: string) => s.length >= minLength && s.length <= maxLength && pattern.test(s) && check(s) }) }
const noChecksum = (pattern: RegExp, min: number, max: number) => rule(pattern, min, max, null, () => true);
const mrzPassport = ['TD1', 'TD2', 'TD3'] as const;
const codes = ['IN','US','GB','CA','AU','DE','FR','AE','SG','JP','KR','NL','BR','MX','ZA','SA','IT','ES','CH','NZ','MY','ID'] as const;
const categories: readonly CountryDocType[] = ['passport', 'national_id', 'tax_id', 'driver_license', 'residence_permit'];
const names: Record<string, string> = { IN:'India',US:'United States',GB:'United Kingdom',CA:'Canada',AU:'Australia',DE:'Germany',FR:'France',AE:'United Arab Emirates',SG:'Singapore',JP:'Japan',KR:'South Korea',NL:'Netherlands',BR:'Brazil',MX:'Mexico',ZA:'South Africa',SA:'Saudi Arabia',IT:'Italy',ES:'Spain',CH:'Switzerland',NZ:'New Zealand',MY:'Malaysia',ID:'Indonesia' };
function declaration(countryCode: string, docType: CountryDocType): CountryDocSpec {
  let identifier: IdentifierRule | null = noChecksum(/^[A-Z0-9]+$/, 5, 20); let availability: CountryDocSpec['availability'] = 'issued';
  if (docType === 'passport') identifier = noChecksum(/^[A-Z0-9<]+$/, 6, 9);
  if (docType === 'driver_license') { availability = 'not_universal'; identifier = null }
  if (countryCode === 'IN' && docType === 'national_id') identifier = rule(/^\d{12}$/, 12, 12, 'verhoeff', (s) => /^[2-9]/.test(s) && verhoeffValid(s));
  if (countryCode === 'IN' && docType === 'tax_id') identifier = noChecksum(/^[A-Z]{5}\d{4}[A-Z]$/, 10, 10);
  if (countryCode === 'BR' && docType === 'tax_id') identifier = rule(/^\d{11}$/, 11, 11, 'modulo-11', (s) => { const a = s.slice(0, 9); return modulo11Valid(a + s[9]) && modulo11Valid(s) });
  if (countryCode === 'ES' && (docType === 'national_id' || docType === 'tax_id')) identifier = rule(/^(?:\d{8}|[XYZ]\d{7})[A-Z]$/, 9, 9, 'spanish-dni-nie', spanishDniNieValid);
  if (countryCode === 'NL' && (docType === 'national_id' || docType === 'tax_id')) identifier = rule(/^\d{9}$/, 9, 9, 'dutch-11-proef', dutch11ProefValid);
  if (['US','GB','CA','AU','NZ'].includes(countryCode) && docType === 'national_id') { availability = 'unavailable'; identifier = null }
  return Object.freeze({ countryCode, docType, displayName: `${names[countryCode]} ${docType.replace('_', ' ')}`, availability, identifier, mrzFormats: Object.freeze([...mrzPassport]) });
}

const registry = new Map<string, CountryDocSpec>();
function freezeSpec(spec: CountryDocSpec): CountryDocSpec { return Object.freeze({ ...spec, mrzFormats: Object.freeze([...spec.mrzFormats]), identifier: spec.identifier ? Object.freeze({ ...spec.identifier }) : null }) }
for (const code of codes) for (const type of categories) registry.set(`${code}:${type}`, freezeSpec(declaration(code, type)));

export function registerCountry(spec: CountryDocSpec): void { if (!/^[A-Z]{2}$/.test(spec.countryCode)) throw new RangeError('countryCode must be two uppercase letters'); const key = `${spec.countryCode}:${spec.docType}`; if (registry.has(key)) throw new Error(`Country document spec already registered: ${key}`); registry.set(key, freezeSpec(spec)); }
export function getCountryDocSpec(countryCode: string, docType: CountryDocType): CountryDocSpec | null { return registry.get(`${countryCode.toUpperCase()}:${docType}`) ?? null }
export function listCountryCodes(): readonly string[] { return Object.freeze([...new Set([...registry.values()].map((x) => x.countryCode))].sort()) }
export function listCountryDocSpecs(countryCode: string): readonly CountryDocSpec[] { return Object.freeze([...registry.values()].filter((x) => x.countryCode === countryCode.toUpperCase())) }
function mask(normalized: string): string { return normalized.length >= 4 ? `${'X'.repeat(normalized.length - 4)}${normalized.slice(-4)}` : '[REDACTED]' }
export function normalizeAndValidateIdentifier(countryCode: string, docType: CountryDocType, raw: string): { normalized: string; masked: string } | { normalized: null; masked: string; review: true } {
  const spec = getCountryDocSpec(countryCode, docType); const normalized = spec?.identifier?.normalize(raw) ?? norm(raw); const masked = mask(normalized);
  if (!spec?.identifier) return { normalized: null, masked, review: true };
  const shapeValid = normalized.length >= spec.identifier.minLength && normalized.length <= spec.identifier.maxLength && spec.identifier.pattern.test(normalized);
  const valid = shapeValid && (!spec.identifier.applies || spec.identifier.validate(normalized));
  return valid ? { normalized, masked } : { normalized: null, masked, review: true };
}

export const CHECKSUM_VALIDATORS = Object.freeze({ luhn: luhnValid, verhoeff: verhoeffValid, 'modulo-11': modulo11Valid, 'icao-7-3-1': icao731Valid, 'spanish-dni-nie': spanishDniNieValid, 'dutch-11-proef': dutch11ProefValid });
