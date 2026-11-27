// Task 3.4 tests: restaurantSplit, subscriptionInvoice, and template selection, run on the
// receipt fixtures. Broader per-fixture assertions are task 3.5.
import { describe, expect, it } from 'vitest';
import { computeBalanceDelta, computeConfidence } from '@/lib/extraction/confidence';
import { parseReceipt, TEMPLATES } from '@/lib/extraction/parsers';
import { restaurantSplit } from '@/lib/extraction/parsers/restaurantSplit';
import { subscriptionInvoice } from '@/lib/extraction/parsers/subscriptionInvoice';
import { normalizeText } from '@/lib/extraction/normalizeText';
import { FIXTURE_NAMES, fixtureBytes, type FixtureName } from '../../helpers/fixtures';

async function parseFixture(name: FixtureName) {
  const text = await normalizeText(fixtureBytes(name), 'text');
  if (text === null) throw new Error(`fixture ${name} has no text`);
  return { text, ...parseReceipt(text) };
}

describe('template selection on the fixtures', () => {
  const expected: Record<FixtureName, string> = {
    'electronics-warranty': 'genericPos',
    'restaurant-split': 'restaurantSplit',
    'streaming-earlier': 'subscriptionInvoice',
    'streaming-latest': 'subscriptionInvoice',
    'edge-unreadable-total': 'genericPos',
    'edge-imbalance-2': 'genericPos',
    'edge-jpy': 'genericPos',
    'edge-kwd': 'genericPos',
    'edge-european-comma': 'genericPos',
    'edge-leap-day': 'genericPos',
    'edge-dec31': 'genericPos',
    'edge-standard-return': 'genericPos',
    'edge-no-merchant': 'genericPos',
  };
  it.each(FIXTURE_NAMES)('%s is parsed by the expected template', async (name) => {
    expect((await parseFixture(name)).template).toBe(expected[name]);
  });

  it('records a source substring for every sourced value in every fixture', async () => {
    for (const name of FIXTURE_NAMES) {
      const { text, parsed } = await parseFixture(name);
      for (const p of parsed.provenance) expect(text, `${name}:${p.field}`).toContain(p.source);
    }
  });

  it('is deterministic on every fixture', async () => {
    for (const name of FIXTURE_NAMES) {
      expect(await parseFixture(name)).toEqual(await parseFixture(name));
    }
  });
});

describe('restaurantSplit', () => {
  it('reads the split bill with per-guest subtotals without double counting', async () => {
    const { parsed, confidence } = await parseFixture('restaurant-split');
    expect(parsed.merchant).toBe('The Copper Kettle');
    expect(parsed.purchase_date).toBe('2024-04-06');
    expect(parsed.currency).toBe('USD');
    expect(parsed.line_items).toEqual([
      { description: 'Margherita Pizza', quantity: 1, amount_minor: 1400 },
      { description: 'Caesar Salad', quantity: 1, amount_minor: 950 },
      { description: 'Linguine Vongole', quantity: 1, amount_minor: 1900 },
      { description: 'Sparkling Water', quantity: 2, amount_minor: 700 },
    ]);
    expect(parsed.tax_minor).toBe(396);
    expect(parsed.tip_minor).toBe(891);
    expect(parsed.total_minor).toBe(6237);
    expect(computeBalanceDelta(parsed)).toBe(0);
    expect(confidence).toBe(100);
  });

  it('has no return or warranty deadline, even though the document is a retail-shaped text', async () => {
    const { parsed } = await parseFixture('restaurant-split');
    expect(parsed.return_term).toEqual({ source: 'none' });
    expect(parsed.warranty_term).toEqual({ source: 'none' });
    expect(parsed.is_recurring).toBe(false);
  });

  it('applies to a plain check with a table, a server and a tip, but not to a lone tip line', () => {
    const check = 'Luigi\nTable 4  Server: Sam\nPasta  $12.00\nTip  $2.00\nTotal  $14.00';
    expect(restaurantSplit.applies?.(check)).toBe(true);
    const retail = 'Shop\nDate: 2024-01-05\nItem A  $10.00\nTip  $1.00\nTotal  $11.00';
    expect(restaurantSplit.applies?.(retail)).toBe(false);
    expect(parseReceipt(retail).template).toBe('genericPos');
  });

  it('reads auto-gratuity as the tip', () => {
    const r = parseReceipt('Luigi\nTable 4  Server: Sam\nDate: 2024-01-05\nPasta  $12.00\nAuto-gratuity (18%)  $2.16\nTotal  $14.16');
    expect(r.template).toBe('restaurantSplit');
    expect(r.parsed.tip_minor).toBe(216);
    expect(r.parsed.total_minor).toBe(1416);
  });

  it('does not take a split share ("per person") as a line item', () => {
    const text = 'Luigi\nTable 4  Server: Sam\nDate: 2024-01-05\nPasta  $12.00\nWine  $8.00\nTotal  $20.00\nPer person  $10.00';
    expect(parseReceipt(text).parsed.line_items).toHaveLength(2);
    const noSummaryFirst = 'Luigi\nTable 4  Server: Sam\nDate: 2024-01-05\nPer person  $10.00\nPasta  $12.00\nTotal  $12.00';
    expect(parseReceipt(noSummaryFirst).parsed.line_items.map((i) => i.description)).toEqual(['Pasta']);
  });
});

describe('subscriptionInvoice', () => {
  it('reads both streaming invoices: invoice date, integer totals, recurring candidate', async () => {
    const earlier = await parseFixture('streaming-earlier');
    const latest = await parseFixture('streaming-latest');
    for (const r of [earlier, latest]) {
      expect(r.parsed.merchant).toBe('StreamFlix, Inc.');
      expect(r.parsed.currency).toBe('USD');
      expect(r.parsed.is_recurring).toBe(true);
      expect(r.parsed.return_term).toEqual({ source: 'none' });
      expect(r.parsed.warranty_term).toEqual({ source: 'none' });
      expect(r.parsed.tax_minor).toBeNull();
      expect(computeBalanceDelta(r.parsed)).toBe(0);
      expect(r.confidence).toBe(100);
    }
    expect(earlier.parsed.purchase_date).toBe('2024-02-15');
    expect(earlier.parsed.total_minor).toBe(1549);
    expect(earlier.parsed.line_items).toEqual([
      { description: 'Premium Plan - Feb 2024', quantity: 1, amount_minor: 1549 },
    ]);
    expect(latest.parsed.purchase_date).toBe('2024-03-16');
    expect(latest.parsed.total_minor).toBe(1799);
    expect(latest.parsed.total_minor! - earlier.parsed.total_minor!).toBe(250);
  });

  it('never takes the billing period or the next billing date as the purchase date', async () => {
    const { parsed } = await parseFixture('streaming-latest');
    expect(parsed.purchase_date).not.toBe('2024-04-16');
    expect(parsed.purchase_date).not.toBe('2024-04-15');
  });

  it('uses a billing-date label and skips renewal dates when there is no invoice date', () => {
    const text =
      'CloudBox\nBilled on: 2024-06-01\nNext billing date: 2024-07-01\nPro plan - monthly subscription  $9.00\nTotal  $9.00\nRenews automatically.';
    const r = parseReceipt(text);
    expect(r.template).toBe('subscriptionInvoice');
    expect(r.parsed.purchase_date).toBe('2024-06-01');
    expect(r.parsed.total_minor).toBe(900);
  });

  it('ignores a renewal date when no label names the purchase date', () => {
    const text = 'CloudBox\nNext billing date: 2024-07-01\nSubscription - Pro  $9.00\nTotal  $9.00\nRenews automatically.';
    expect(parseReceipt(text).parsed.purchase_date).toBeNull();
  });

  it('does not apply to a retail receipt that mentions a membership once', () => {
    const retail = 'Shop\nDate: 2024-01-05\nItem A  $10.00\nTotal  $10.00\nAsk about our subscription box.';
    expect(subscriptionInvoice.applies?.(retail)).toBe(false);
    expect(parseReceipt(retail).template).toBe('genericPos');
  });

  it('keeps the earlier and later streaming invoices 27 to 33 days apart', async () => {
    const days = (a: string, b: string): number =>
      Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8))) / 86_400_000);
    const gap = days(
      (await parseFixture('streaming-earlier')).parsed.purchase_date!,
      (await parseFixture('streaming-latest')).parsed.purchase_date!,
    );
    expect(gap).toBeGreaterThanOrEqual(27);
    expect(gap).toBeLessThanOrEqual(33);
  });
});

describe('retail fixtures still go through genericPos', () => {
  it('electronics: printed warranty, unprinted return window', async () => {
    const { parsed, confidence } = await parseFixture('electronics-warranty');
    expect(parsed.merchant).toBe('BestBuy');
    expect(parsed.purchase_date).toBe('2024-03-14');
    expect(parsed.total_minor).toBe(34999);
    expect(parsed.tax_minor).toBe(0);
    expect(parsed.warranty_term).toEqual({ source: 'printed', term: { value: 1, unit: 'years' } });
    expect(parsed.return_term).toEqual({ source: 'unprinted' });
    expect(confidence).toBe(100);
  });

  it('every fixture balances except the unreadable-total and imbalance-of-2 documents', async () => {
    for (const name of FIXTURE_NAMES) {
      const { parsed } = await parseFixture(name);
      if (name === 'edge-unreadable-total') {
        expect(parsed.total_minor).toBeNull();
        expect(computeConfidence(parsed)).toBe(0);
      } else if (name === 'edge-imbalance-2') {
        expect(computeBalanceDelta(parsed)).toBe(2);
      } else {
        expect(computeBalanceDelta(parsed), name).toBe(0);
      }
    }
  });

  it('edge documents read as designed', async () => {
    const get = async (n: FixtureName) => (await parseFixture(n)).parsed;
    expect(await get('edge-jpy')).toMatchObject({ currency: 'JPY', minor_unit_exponent: 0, total_minor: 1848, tax_minor: 168 });
    expect(await get('edge-kwd')).toMatchObject({ currency: 'KWD', minor_unit_exponent: 3, total_minor: 2570500 });
    expect(await get('edge-european-comma')).toMatchObject({
      currency: 'EUR',
      purchase_date: '2024-03-14',
      tax_minor: 25059,
      total_minor: 156949,
    });
    expect(await get('edge-leap-day')).toMatchObject({ purchase_date: '2024-02-29' });
    expect(await get('edge-dec31')).toMatchObject({
      purchase_date: '2023-12-31',
      return_term: { source: 'printed', term: { value: 30, unit: 'days' } },
    });
    expect(await get('edge-standard-return')).toMatchObject({ return_term: { source: 'standard' } });
    expect(await get('edge-no-merchant')).toMatchObject({ merchant: null, total_minor: 1550 });
  });
});

describe('registry', () => {
  it('lists specialised templates before genericPos', () => {
    expect(TEMPLATES.map((t) => t.name)).toEqual(['restaurantSplit', 'subscriptionInvoice', 'genericPos']);
  });

  it('skips a template whose applies() is false and throws when none applies', () => {
    const never = { ...restaurantSplit, name: 'never', applies: () => false };
    expect(() => parseReceipt('x', {}, [never])).toThrow(RangeError);
  });
});
