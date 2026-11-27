import { describe, expect, it } from 'vitest';
import { icao731CheckDigit, parseMrz, validateIcao731 } from '@/lib/extract/mrz';

const checked = (value: string) => `${value}${icao731CheckDigit(value)}`;
function td3(): string[] {
  const l1 = `P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<`;
  const number = checked('L898902C3');
  const l2prefix = `740812${icao731CheckDigit('740812')}F120415${icao731CheckDigit('120415')}UTO`;
  const l2 = l2prefix.padEnd(43, '<');
  const composite = icao731CheckDigit(`${number}${l1.slice(15)}740812${l2[6]}120415${l2.slice(18)}`);
  return [`P<UTO${number}${l1.slice(15)}`, `${l2}${composite}`];
}
describe('MRZ', () => {
  it('calculates ICAO 7-3-1 checks', () => { expect(icao731CheckDigit('L898902C3')).toBe(6); expect(validateIcao731('L898902C3', '6')).toBe(true) });
  it('parses TD3 fields and checks', () => {
    const lines = td3(); const result = parseMrz(lines, { referenceDate: '2025-01-01' });
    expect(result.format).toBe('TD3'); expect(result.documentNumber).toBe('L898902C3'); expect(result.holderName).toBe('ANNA MARIA'); expect(result.dateOfBirth).toBe('1974-08-12'); expect(result.dateOfExpiry).toBe('2012-04-15');
  });
  it('does not return an unchecked document number', () => { const lines = td3(); lines[0] = `${lines[0].slice(0, 14)}${lines[0][14] === '9' ? '8' : '9'}${lines[0].slice(15)}`; const result = parseMrz(lines, { referenceDate: '2025-01-01' }); expect(result.documentNumber).toBeNull(); expect(result.reviewReasons).toContain('invalid_check_digit') });
  it('rejects incomplete input without inventing fields', () => { const result = parseMrz(['P<UTO'], { referenceDate: '2025-01-01' }); expect(result.format).toBeNull(); expect(result.documentNumber).toBeNull(); expect(result.reviewReasons).toContain('invalid_length') });
});
