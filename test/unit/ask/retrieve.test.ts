import { describe, expect, it } from 'vitest';
import { escapeLike, retrieveReceipts } from '@/lib/ask/retrieve';
import { parseQuestion } from '@/lib/ask/parseQuestion';
import { freshDb } from '../../helpers/db';
import { persistBill } from '../../helpers/series';

describe('escapeLike', () => {
  it('escapes backslash, percent and underscore for a LIKE ESCAPE clause', () => {
    expect(escapeLike("50%_off\\today")).toBe("50\\%\\_off\\\\today");
  });
});

describe('retrieveReceipts', () => {
  it('orders by purchase date then id descending and limits ordinary searches to 20', () => {
    const db = freshDb();
    try {
      for (let i = 0; i < 25; i++) persistBill(db, { merchant: 'Acme', item: `Item${i}`, date: `2024-01-${String((i % 28) + 1).padStart(2, '0')}`, total: i + 1 });
      const r = retrieveReceipts(db, parseQuestion('find acme', '2024-06-15'));
      expect(r.rows).toHaveLength(20);
      expect(r.truncated).toBe(true);
      expect(r.rows[0].purchase_date! >= r.rows[1].purchase_date!).toBe(true);
    } finally {
      db.close();
    }
  });

  it('requires every keyword, supports plural variants, and treats wildcards literally', () => {
    const db = freshDb();
    try {
      persistBill(db, { merchant: 'Sony', item: 'Headphone', date: '2024-01-01', total: 100 });
      persistBill(db, { merchant: 'Sony', item: 'Camera', date: '2024-01-02', total: 200 });
      expect(retrieveReceipts(db, parseQuestion('find sony headphones', '2024-06-15')).rows).toHaveLength(1);
      expect(retrieveReceipts(db, parseQuestion('find sony camera', '2024-06-15')).rows).toHaveLength(1);
      expect(retrieveReceipts(db, parseQuestion('find sony headphones camera', '2024-06-15')).rows).toHaveLength(0);
      expect(retrieveReceipts(db, {
        intent: 'find',
        dateRange: null,
        amount: { min: null, max: null },
        keywords: [{ word: '%', variants: ['%'] }],
      }).rows).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it('amount bounds select the row exponent without floating point', () => {
    const db = freshDb();
    try {
      persistBill(db, { merchant: 'Usd', item: 'A', date: '2024-01-01', total: 10000, currency: 'USD', exponent: 2 });
      persistBill(db, { merchant: 'Jpy', item: 'B', date: '2024-01-02', total: 10000, currency: 'JPY', exponent: 0 });
      const r = retrieveReceipts(db, parseQuestion('find receipts over $50', '2024-06-15'));
      expect(r.rows.map((x) => x.currency).sort()).toEqual(['JPY', 'USD']);
      expect(retrieveReceipts(db, parseQuestion('find receipts under $50', '2024-06-15')).rows).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it('total_spent excludes needs-review rows and reports how many were excluded', () => {
    const db = freshDb();
    try {
      persistBill(db, { merchant: 'Good', item: 'A', date: '2024-01-01', total: 1000 });
      persistBill(db, { merchant: 'Review', item: 'B', date: '2024-01-02', total: 2000, needsReview: true });
      const r = retrieveReceipts(db, parseQuestion('total spent in January 2024', '2024-06-15'));
      expect(r.rows.map((x) => x.merchant)).toEqual(['Good']);
      expect(r.excludedForReview).toBe(1);
    } finally {
      db.close();
    }
  });
});
