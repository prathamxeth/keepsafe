import { describe, expect, it } from 'vitest';
import { itemKey, merchantKey, seriesKey } from '@/lib/recurring/normalize';

describe('merchantKey', () => {
  it('gives the same key for different spellings of one merchant', () => {
    for (const name of ['Netflix, Inc.', 'NETFLIX INC', 'netflix inc.', 'Netflix', '  Netflix   Inc  ']) {
      expect(merchantKey(name), name).toBe('netflix');
    }
  });

  it('strips diacritics, applies NFKC, and collapses punctuation', () => {
    expect(merchantKey('Café Münch GmbH')).toBe('cafe munch');
    expect(merchantKey('ＡＣＭＥ　Corp')).toBe('acme'); // full-width letters and space
    expect(merchantKey("Joe's -- Diner & Grill")).toBe('joe s diner grill');
  });

  it('drops legal suffixes only at the end, repeatedly, and never the last token', () => {
    expect(merchantKey('Acme Co Ltd')).toBe('acme');
    expect(merchantKey('Inc Acme')).toBe('inc acme');
    expect(merchantKey('Inc')).toBe('inc');
    expect(merchantKey('Co.')).toBe('co');
  });

  it('keeps non-Latin letters and digits, and is empty for text without either', () => {
    expect(merchantKey('日本 商店')).toBe('日本 商店');
    expect(merchantKey('7-Eleven')).toBe('7 eleven');
    expect(merchantKey('!!! ---')).toBe('');
    expect(merchantKey('')).toBe('');
  });
});

describe('itemKey', () => {
  const item = (description: string, amount_minor: number) => ({ description, amount_minor });

  it('removes month names and digit-only tokens', () => {
    expect(itemKey([item('Premium - Jan 2024', 1549)])).toBe('premium');
    expect(itemKey([item('Premium - Feb 2024', 1799)])).toBe('premium');
    expect(itemKey([item('Premium Plan - September 2024', 1)])).toBe('premium plan');
    expect(itemKey([item('Premium (Sept. 24)', 1)])).toBe('premium');
    expect(itemKey([item('Plan Q1 2024', 1)])).toBe('plan q1'); // "q1" is not digits only
  });

  it('uses the largest line item, and the first on a tie', () => {
    expect(itemKey([item('Setup fee', 500), item('Premium Plan', 1549), item('Tax adj', 100)])).toBe('premium plan');
    expect(itemKey([item('Alpha', 100), item('Beta', 100)])).toBe('alpha');
    expect(itemKey([item('Credit', -500), item('Plan', -100)])).toBe('plan');
  });

  it('is empty with no line items, or when nothing is left after removal', () => {
    expect(itemKey([])).toBe('');
    expect(itemKey([item('Jan 2024', 100)])).toBe('');
  });
});

describe('seriesKey', () => {
  const items = [{ description: 'Premium Plan - Mar 2024', amount_minor: 1799 }];
  it('joins the merchant key and the item key with a bar', () => {
    expect(seriesKey('StreamFlix, Inc.', items)).toBe('streamflix|premium plan');
  });
  it('has an empty item part for a receipt with no items, a merchant-only series', () => {
    expect(seriesKey('StreamFlix', [])).toBe('streamflix|');
  });
  it('is null when the merchant is null or has no letters or digits', () => {
    expect(seriesKey(null, items)).toBeNull();
    expect(seriesKey('***', items)).toBeNull();
    expect(seriesKey('', items)).toBeNull();
  });
});
