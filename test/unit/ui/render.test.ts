// Task 6.10: server components render to HTML for the receipt states that matter. Uses
// react-dom/server, with receipts built by hand or read from a seeded in-memory vault.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Database } from 'better-sqlite3';
import { createElement, type Attributes, type FunctionComponent } from 'react';
import { renderToString } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AlertsPanel } from '@/components/AlertsPanel';
import { CountdownBadge } from '@/components/CountdownBadge';
import { ReceiptCard } from '@/components/ReceiptCard';
import { ReceiptDetailView } from '@/components/ReceiptDetail';
import { SummaryTiles } from '@/components/VaultSummary';
import { getReceiptWithItems, getVaultSummary, listOpenAlerts, type ReceiptDetail, type ReceiptListItem } from '@/lib/db/queries';
import { seedVault } from '@/lib/db/seed';
import { ingestFile } from '@/lib/ingest/ingestFile';
import { fixtureBytes } from '../../helpers/fixtures';
import { freshDb } from '../../helpers/db';

function render<P extends object>(component: FunctionComponent<P>, props: P): string {
  return renderToString(createElement(component, props as P & Attributes));
}

/** Visible and screen-reader text of the HTML, with React's text separators removed. */
function text(html: string): string {
  return html
    .replace(/<!-- -->/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

const TODAY = '2024-03-01';

describe('CountdownBadge', () => {
  const badge = (deadline: string, isEstimated = false) => render(CountdownBadge, { kind: 'return', deadline, isEstimated, today: TODAY });

  it('is emerald above 14 days, amber at 14 and on the last day, and muted once passed', () => {
    expect(badge('2024-03-16')).toContain('data-tone="emerald"'); // 15 days
    expect(badge('2024-03-15')).toContain('data-tone="amber"'); // 14 days
    expect(text(badge('2024-03-15'))).toContain('14 days left');
    expect(badge('2024-03-01')).toContain('data-tone="amber"');
    expect(text(badge('2024-03-01'))).toContain('Last day');
    expect(badge('2024-02-29')).toContain('data-tone="muted"');
    expect(text(badge('2024-02-29'))).toContain('Expired');
  });

  it('marks an estimated deadline visibly and for screen readers, and only then', () => {
    const estimated = badge('2024-03-31', true);
    expect(estimated).toMatch(/>est</);
    expect(text(estimated)).toContain('Estimated, not printed on the receipt.');
    const printed = badge('2024-03-31', false);
    expect(printed).not.toMatch(/>est</);
    expect(text(printed)).not.toContain('Estimated');
  });

  it('names the kind and the date', () => {
    expect(text(render(CountdownBadge, { kind: 'warranty', deadline: '2025-03-14', isEstimated: false, today: TODAY }))).toContain(
      'Warranty expires Mar 14, 2025',
    );
  });
});

describe('ReceiptCard', () => {
  const base: ReceiptListItem = {
    id: 7,
    merchant: 'BestBuy',
    purchase_date: '2024-02-20',
    currency: 'USD',
    minor_unit_exponent: 2,
    total_minor: 34999,
    needs_review: false,
    review_reasons: [],
    return_deadline: '2024-03-21',
    return_window_is_estimated: false,
    warranty_expires_on: '2025-02-20',
    warranty_is_estimated: false,
    is_recurring: false,
    price_hike_detected: false,
    price_hike_delta_minor: null,
    source: 'upload',
    created_at: '2024-02-20T10:00:00.000Z',
    first_item: 'Sony WH-1000XM5',
    item_count: 2,
  };
  const card = (over: Partial<ReceiptListItem> = {}, selected = false) =>
    render(ReceiptCard, { receipt: { ...base, ...over }, today: TODAY, href: '/?receipt=7', selected });

  it('a normal receipt: merchant, first item, total, date, two live countdowns, and its link', () => {
    const html = card();
    const t = text(html);
    expect(t).toContain('BestBuy');
    expect(t).toContain('Sony WH-1000XM5 +1 more');
    expect(t).toContain('$349.99');
    expect(t).toContain('Feb 20, 2024');
    expect(t).toContain('20 days left');
    expect(html.match(/data-tone="emerald"/g)).toHaveLength(2);
    expect(html).toContain('href="/?receipt=7"');
    expect(t).not.toContain('Needs a quick look');
    expect(t).not.toContain('Sample');
  });

  it('an estimated deadline carries the est marker', () => {
    const html = card({ return_window_is_estimated: true });
    expect(html).toMatch(/>est</);
    expect(text(html)).toContain('Estimated, not printed on the receipt.');
  });

  it('a receipt that needs review shows the review state and no invented values', () => {
    const t = text(card({ needs_review: true, review_reasons: ['total_unreadable'], total_minor: null, merchant: null, purchase_date: null, return_deadline: null, warranty_expires_on: null }));
    expect(t).toContain('Needs a quick look');
    expect(t).toContain('Unknown merchant');
    expect(t).toContain('Total unreadable');
    expect(t).toContain('No date');
    expect(t).not.toMatch(/\$\d/);
  });

  it('a price hike shows the exact increase', () => {
    const t = text(card({ is_recurring: true, price_hike_detected: true, price_hike_delta_minor: 250, return_deadline: null, warranty_expires_on: null }));
    expect(t).toContain('Price up +$2.50');
    expect(t).not.toContain('Recurring');
  });

  it('a recurring bill without a hike, sample data, and the selected state', () => {
    expect(text(card({ is_recurring: true }))).toContain('Recurring');
    expect(text(card({ source: 'seed' }))).toContain('Sample');
    expect(card({}, true)).toContain('aria-current="true"');
  });

  it('JPY and KWD totals keep their own minor units', () => {
    expect(text(card({ currency: 'JPY', minor_unit_exponent: 0, total_minor: 1848 }))).toContain('JPY 1,848');
    expect(text(card({ currency: 'KWD', minor_unit_exponent: 3, total_minor: 2570500 }))).toContain('KWD 2,570.500');
  });
});

describe('sky glass design system', () => {
  const base: ReceiptListItem = {
    id: 3,
    merchant: 'BestBuy',
    purchase_date: '2024-02-20',
    currency: 'USD',
    minor_unit_exponent: 2,
    total_minor: 34999,
    needs_review: false,
    review_reasons: [],
    return_deadline: '2024-03-21',
    return_window_is_estimated: false,
    warranty_expires_on: '2025-02-20',
    warranty_is_estimated: false,
    is_recurring: false,
    price_hike_detected: false,
    price_hike_delta_minor: null,
    source: 'upload',
    created_at: '2024-02-20T10:00:00.000Z',
    first_item: 'Sony WH-1000XM5',
    item_count: 1,
  };

  it('renders open-glass-ui surfaces instead of the old dark vault classes', () => {
    const html = render(ReceiptCard, { receipt: base, today: TODAY, href: '/?receipt=3' });
    expect(html).toContain('ogui-glass');
    expect(html).toContain('ogui-badge');
    expect(html).not.toContain('#0C0E12');
    expect(html).not.toMatch(/bg-vault-|text-paper-|border-vault-/);
  });

  it('uses the tuned light-glass status colours for each badge tone', () => {
    const tone = (deadline: string) => render(CountdownBadge, { kind: 'return', deadline, isEstimated: false, today: TODAY });
    expect(tone('2024-04-30')).toContain('#0E8A5B'); // active emerald
    expect(tone('2024-03-10')).toContain('#B86B00'); // expiring amber
    expect(tone('2024-02-01')).toContain('#5B6E87'); // expired slate
    const hiked = render(ReceiptCard, {
      receipt: { ...base, price_hike_detected: true, price_hike_delta_minor: 250, is_recurring: true },
      today: TODAY,
      href: '/?receipt=3',
    });
    expect(hiked).toContain('#C42B45'); // price-hike rose
  });

  it('keeps the ?receipt=<id> URL semantics the server pages depend on', () => {
    const html = render(ReceiptCard, { receipt: base, today: TODAY, href: '/?receipt=3', selected: true });
    expect(html).toContain('href="/?receipt=3"');
    expect(html).toContain('aria-current="true"');
    expect(html).toContain('data-receipt-id="3"');
  });
});

describe('with a seeded vault', () => {
  let db: Database;
  let root: string;
  let ids: { electronics: number; restaurant: number; earlier: number; latest: number; review: number };
  const detail = (id: number): ReceiptDetail => getReceiptWithItems(db, id) as ReceiptDetail;

  beforeAll(async () => {
    db = freshDb();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-render-'));
    const vaultDir = path.join(root, 'vault');
    const [electronics, restaurant, earlier, latest] = seedVault(db, { vaultDir }).receiptIds;
    const review = await ingestFile({
      bytes: fixtureBytes('edge-unreadable-total'),
      filename: 'cafe.txt',
      source: 'upload',
      db,
      deps: { vaultDir, inboxDir: path.join(root, 'inbox') },
    });
    ids = { electronics, restaurant, earlier, latest, review: review.receiptId! };
  });
  afterAll(() => {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  describe('ReceiptDetailView', () => {
    it('the restaurant bill: items with quantities, tax, tip, the balance check, and no deadlines', () => {
      const t = text(render(ReceiptDetailView, { receipt: detail(ids.restaurant), today: '2024-04-06', variant: 'page', titleId: 't' }));
      expect(t).toContain('The Copper Kettle');
      expect(t).toContain('Sparkling Water ×2 $7.00');
      expect(t).toContain('Tax $3.96');
      expect(t).toContain('Tip $8.91');
      expect(t).toContain('Total $62.37');
      expect(t).toContain('The items, tax and tip add up to the total.');
      expect(t).toContain('No return window or warranty applies to this receipt.');
    });

    it('active deadlines: estimated and printed labels, and .ics links for return, warranty and both', () => {
      const html = render(ReceiptDetailView, { receipt: detail(ids.electronics), today: '2024-03-20', variant: 'page', titleId: 't' });
      const t = text(html);
      expect(t).toContain('Estimated: standard 30-day policy assumed, not printed on the receipt.');
      expect(t).toContain('Printed on the receipt.');
      for (const kind of ['return', 'warranty', 'all']) expect(html).toContain(`href="/api/receipts/${ids.electronics}/calendar.ics?kind=${kind}"`);
    });

    it('passed deadlines: no calendar links, and it says why', () => {
      const html = render(ReceiptDetailView, { receipt: detail(ids.electronics), today: '2026-11-24', variant: 'page', titleId: 't' });
      expect(html).not.toContain('calendar.ics');
      expect(text(html)).toContain('These deadlines have passed');
    });

    it('a price hike links to the previous invoice, in the drawer or as a page', () => {
      const drawer = render(ReceiptDetailView, { receipt: detail(ids.latest), today: TODAY, variant: 'drawer', titleId: 'd' });
      expect(text(drawer)).toContain('Price went up +$2.50');
      expect(text(drawer)).toContain('USD 15.49 → USD 17.99');
      expect(drawer).toContain(`href="/?receipt=${ids.earlier}"`);
      expect(drawer).toMatch(/<h2 id="d"/);
      const page = render(ReceiptDetailView, { receipt: detail(ids.latest), today: TODAY, variant: 'page', titleId: 'p' });
      expect(page).toContain(`href="/receipts/${ids.earlier}"`);
      expect(page).toMatch(/<h1 id="p"/);
    });

    it('a receipt that needs review lists its reasons and checks nothing it cannot read', () => {
      const t = text(render(ReceiptDetailView, { receipt: detail(ids.review), today: TODAY, variant: 'page', titleId: 't' }));
      expect(t).toContain('Needs a quick look');
      expect(t).toContain('The total could not be read');
      expect(t).toContain('We only show details that could be read.');
      expect(t).toContain('Not checked: the total could not be read.');
    });
  });

  it('AlertsPanel: price hike, review reasons, deadlines, and the export link', () => {
    const t = text(render(AlertsPanel, { alerts: listOpenAlerts(db), today: '2024-03-20', canExport: true }));
    expect(t).toContain('Price up +$2.50');
    expect(t).toContain('USD 15.49 → USD 17.99');
    expect(t).toContain('The total could not be read');
    expect(t).toContain('Return window');
    expect(t).toContain('Save upcoming reminders');
    const empty = text(render(AlertsPanel, { alerts: [], today: TODAY, canExport: false }));
    expect(empty).toContain('Nothing needs your attention.');
    expect(empty).not.toContain('Export');
  });

  it('SummaryTiles: counts and the next deadline', () => {
    const t = text(render(SummaryTiles, { summary: getVaultSummary(db, '2024-03-20'), today: '2024-03-20' }));
    expect(t).toContain('Receipts 5');
    expect(t).toContain('Upcoming deadlines 4');
    expect(t).toContain('next Apr 13, 2024, 24 days left');
    expect(t).toContain('Bill increases 1');
    expect(t).toContain('Needs a quick look 1');
  });
});
