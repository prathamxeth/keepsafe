import { describe, expect, it } from 'vitest';
import { cadenceFor, CADENCE_BANDS, hikeMessage, hikeSeverity } from '@/lib/recurring/detect';
import { formatTenths, isPriceHike, percentTenths } from '@/lib/recurring/threshold';

describe('isPriceHike', () => {
  it('flags any increase at the default threshold of 0', () => {
    expect(isPriceHike(1549, 1799, 0)).toBe(true);
    expect(isPriceHike(1549, 1550, 0)).toBe(true);
    expect(isPriceHike(1549, 1549, 0)).toBe(false);
    expect(isPriceHike(1549, 1000, 0)).toBe(false);
  });

  it('compares with the percentage exactly, with no rounding', () => {
    expect(isPriceHike(1000, 1200, 20)).toBe(true); // exactly 20%
    expect(isPriceHike(1000, 1199, 20)).toBe(false);
    expect(isPriceHike(3, 4, 33)).toBe(true); // 33.33...%
    expect(isPriceHike(3, 4, 34)).toBe(false);
    expect(isPriceHike(1, 11, 1000)).toBe(true); // +1000%
    expect(isPriceHike(1, 10, 1000)).toBe(false);
  });

  it('does not overflow near the safe-integer limit', () => {
    const max = Number.MAX_SAFE_INTEGER;
    expect(isPriceHike(max - 1, max, 1000)).toBe(false);
    expect(isPriceHike(1, max, 1000)).toBe(true);
  });

  it('is false for a non-positive old price', () => {
    expect(isPriceHike(0, 100, 0)).toBe(false);
    expect(isPriceHike(-5, 100, 0)).toBe(false);
  });

  it('throws RangeError for a float, NaN or an unsafe integer', () => {
    expect(() => isPriceHike(15.5, 18, 0)).toThrow(RangeError);
    expect(() => isPriceHike(1549, 17.99, 0)).toThrow(RangeError);
    expect(() => isPriceHike(1549, 1799, 0.5)).toThrow(RangeError);
    expect(() => isPriceHike(NaN, 1799, 0)).toThrow(RangeError);
    expect(() => isPriceHike(Number.MAX_SAFE_INTEGER + 2, 1, 0)).toThrow(RangeError);
  });
});

describe('percentTenths and formatTenths', () => {
  it('floors to tenths of a percent: 161 is 16.1%', () => {
    expect(percentTenths(1549, 1799)).toBe(161);
    expect(percentTenths(1000, 1200)).toBe(200);
    expect(percentTenths(3, 4)).toBe(333); // floor of 333.33
    expect(percentTenths(1000, 1000)).toBe(0);
    expect(percentTenths(1000, 900)).toBe(-100);
  });
  it('rejects non-integers and a non-positive old price', () => {
    expect(() => percentTenths(1.5, 2)).toThrow(RangeError);
    expect(() => percentTenths(0, 2)).toThrow(RangeError);
  });
  it('formats with string arithmetic', () => {
    expect(formatTenths(161)).toBe('16.1');
    expect(formatTenths(200)).toBe('20.0');
    expect(formatTenths(5)).toBe('0.5');
    expect(formatTenths(0)).toBe('0.0');
    expect(formatTenths(-5)).toBe('-0.5');
    expect(formatTenths(12345)).toBe('1234.5');
  });
});

describe('cadence bands and severity', () => {
  it('the bands are 6-8, 27-33, 88-94 and 360-371 and do not overlap', () => {
    expect(CADENCE_BANDS.map((b) => [b.min, b.max])).toEqual([[6, 8], [27, 33], [88, 94], [360, 371]]);
    for (let g = 0; g <= 400; g++) expect(CADENCE_BANDS.filter((b) => g >= b.min && g <= b.max).length).toBeLessThanOrEqual(1);
  });
  it('names the cadence, or null outside every band', () => {
    expect(cadenceFor(7)).toBe('weekly');
    expect(cadenceFor(30)).toBe('monthly');
    expect(cadenceFor(91)).toBe('quarterly');
    expect(cadenceFor(365)).toBe('yearly');
    expect([5, 9, 14, 26, 34, 60, 87, 95, 359, 372, -30, 0].map(cadenceFor)).toEqual(Array(12).fill(null));
  });
  it('severity is critical at 20% or more', () => {
    expect(hikeSeverity(1000, 1200)).toBe('critical');
    expect(hikeSeverity(1000, 1199)).toBe('warning');
  });
  it('builds the message from integers: ISO code, delta and floored percent', () => {
    expect(hikeMessage('Premium', 'USD', 2, 1549, 1799)).toBe('Premium: USD 15.49 -> USD 17.99 (+USD 2.50, +16.1%)');
    expect(hikeMessage('Ramen Ya', 'JPY', 0, 1000, 1500)).toBe('Ramen Ya: JPY 1,000 -> JPY 1,500 (+JPY 500, +50.0%)');
    expect(hikeMessage('Al Salam', 'KWD', 3, 1000, 1001)).toBe('Al Salam: KWD 1.000 -> KWD 1.001 (+KWD 0.001, +0.1%)');
  });
});
