import { describe, expect, it } from 'vitest';
import { dutch11ProefValid, getCountryDocSpec, luhnValid, listCountryCodes, normalizeAndValidateIdentifier, registerCountry, spanishDniNieValid, verhoeffValid } from '@/lib/countries/registry';

describe('country registry', () => {
  it('contains exactly the declared countries', () => { expect(listCountryCodes()).toEqual(['AE','AU','BR','CA','CH','DE','ES','FR','GB','ID','IN','IT','JP','KR','MX','MY','NL','NZ','SA','SG','US','ZA']) });
  it('validates representative algorithms and identifiers', () => { expect(luhnValid('79927398713'), 'luhn').toBe(true); expect(verhoeffValid('2363'), 'verhoeff').toBe(true); expect(spanishDniNieValid('12345678Z'), 'dni').toBe(true); expect(dutch11ProefValid('100000002'), 'dutch').toBe(true); expect(getCountryDocSpec('IN', 'national_id')?.identifier?.checksum).toBe('verhoeff') });
  it('normalizes, masks, and rejects invalid identifiers', () => { const good = normalizeAndValidateIdentifier('IN', 'tax_id', 'abcde 1234 f'); expect(good).toEqual({ normalized: 'ABCDE1234F', masked: 'XXXXXX234F' }); const bad = normalizeAndValidateIdentifier('IN', 'national_id', '123456789012'); expect(bad).toHaveProperty('review', true); expect(bad.normalized).toBeNull() });
  it('rejects duplicate registrations', () => { expect(() => registerCountry(getCountryDocSpec('IN', 'passport')!)).toThrow() });
  it('does not expose mutable registry arrays', () => { const specs = getCountryDocSpec('IN', 'passport')!; expect(Object.isFrozen(specs)).toBe(true); expect(Object.isFrozen(specs.mrzFormats)).toBe(true) });
});
