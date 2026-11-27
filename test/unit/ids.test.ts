import { describe, expect, it } from 'vitest';
import { parseReceiptId } from '@/lib/ids';

describe('parseReceiptId', () => {
  it('accepts a canonical positive decimal id', () => {
    expect(parseReceiptId('1')).toBe(1);
    expect(parseReceiptId('42')).toBe(42);
    expect(parseReceiptId('9007199254740991')).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('rejects anything else, including arrays from repeated search params', () => {
    for (const bad of ['0', '01', '-1', '+1', '1.0', '1e3', ' 1', '1 ', 'abc', '', '9007199254740993', '12345678901234567']) {
      expect(parseReceiptId(bad), bad).toBeNull();
    }
    expect(parseReceiptId(['1', '2'])).toBeNull();
    expect(parseReceiptId(undefined)).toBeNull();
    expect(parseReceiptId(null)).toBeNull();
  });
});
