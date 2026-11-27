// Feature: papertrail, Property 5: Price-hike threshold monotonicity and integer exactness
// **Validates: Requirements 2.3**
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays } from '@/lib/deadlines';
import { cadenceFor, detectRecurring } from '@/lib/recurring/detect';
import { isPriceHike } from '@/lib/recurring/threshold';
import { freshDb } from '../../../../helpers/db';
import { hikeAlerts, hikeRow, persistBill } from '../../../../helpers/series';

// ---------------------------------------------------------------------------
// isPriceHike (pure)
// ---------------------------------------------------------------------------
const oracle = (o: number, n: number, pct: number): boolean => n > o && BigInt(n - o) * BigInt(100) >= BigInt(o) * BigInt(pct);
const oldPrice = fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER });
const anyPrice = fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER });
const pct = fc.integer({ min: 0, max: 1000 });
// Prices near the boundary, where the answer flips.
const nearBoundary = fc
  .record({ o: fc.integer({ min: 1, max: 1e12 }), p: pct, off: fc.integer({ min: -2, max: 2 }) })
  .map(({ o, p, off }) => ({ o, p, n: Math.max(0, o + Math.ceil((o * p) / 100) + off) }));

describe('Property 5: isPriceHike', () => {
  it('equals the BigInt oracle for any safe integers, with no rounding', () => {
    fc.assert(fc.property(oldPrice, anyPrice, pct, (o, n, p) => isPriceHike(o, n, p) === oracle(o, n, p)));
  });

  it('equals the oracle at the boundary, where an off-by-one would show', () => {
    fc.assert(
      fc.property(nearBoundary, ({ o, n, p }) => {
        expect(isPriceHike(o, n, p)).toBe(oracle(o, n, p));
      }),
    );
  });

  it('is false whenever new <= old', () => {
    fc.assert(
      fc.property(oldPrice, fc.double({ min: 0, max: 1, noNaN: true }), pct, (o, f, p) => {
        const n = Math.floor(o * f);
        expect(n <= o).toBe(true);
        expect(isPriceHike(o, n, p)).toBe(false);
        expect(isPriceHike(o, o, p)).toBe(false);
      }),
    );
  });

  it('is monotone in the new price', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1e12 }), fc.integer({ min: 0, max: 2e12 }), fc.integer({ min: 0, max: 1e12 }), pct, (o, n, extra, p) => {
        if (isPriceHike(o, n, p)) expect(isPriceHike(o, n + extra, p)).toBe(true);
      }),
    );
  });

  it('is anti-monotone in the threshold', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1e12 }), fc.integer({ min: 0, max: 2e12 }), pct, pct, (o, n, a, b) => {
        const [lo, hi] = a <= b ? [a, b] : [b, a];
        if (isPriceHike(o, n, hi)) expect(isPriceHike(o, n, lo)).toBe(true);
      }),
    );
  });

  it('is scale-invariant: multiplying both prices by k >= 1 does not change the result', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1e6 }), fc.integer({ min: 0, max: 2e6 }), fc.integer({ min: 1, max: 1e6 }), pct, (o, n, k, p) => {
        expect(isPriceHike(o * k, n * k, p)).toBe(isPriceHike(o, n, p));
      }),
    );
  });

  it('throws RangeError for a non-integer or unsafe argument', () => {
    fc.assert(
      fc.property(fc.double({ noInteger: true, noNaN: true, min: 0.01, max: 1e6 }), (x) => {
        expect(() => isPriceHike(x, 100, 0)).toThrow(RangeError);
        expect(() => isPriceHike(100, x, 0)).toThrow(RangeError);
        expect(() => isPriceHike(100, 200, x)).toThrow(RangeError);
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// Series persisted through persistReceipt (in-memory SQLite)
// ---------------------------------------------------------------------------
const BANDS: [number, number][] = [[6, 8], [27, 33], [88, 94], [360, 371]];
const inBand = (g: number): boolean => BANDS.some(([lo, hi]) => g >= lo && g <= hi);
const startDate = fc
  .record({ y: fc.integer({ min: 2000, max: 2030 }), m: fc.integer({ min: 1, max: 12 }), d: fc.integer({ min: 1, max: 28 }) })
  .map(({ y, m, d }) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);

/** 2 to 6 invoices, one shared band, earlier totals equal, the last one higher. */
const seriesArb = fc
  .tuple(fc.constantFrom(...BANDS), fc.integer({ min: 2, max: 6 }), fc.integer({ min: 1, max: 1e9 }), fc.integer({ min: 1, max: 1e9 }), startDate)
  .chain(([[lo, hi], len, base, bump, start]) =>
    fc.array(fc.integer({ min: lo, max: hi }), { minLength: len - 1, maxLength: len - 1 }).map((gaps) => ({ gaps, base, last: base + bump, start })),
  );

describe('Property 5: persisted series', () => {
  it('stores exactly one price_hike alert, on the last invoice, with delta last - previous; re-running keeps one', () => {
    fc.assert(
      fc.property(seriesArb, fc.integer({ min: 1, max: 4 }), ({ gaps, base, last, start }, reruns) => {
        const db = freshDb();
        try {
          let date = start;
          const ids: number[] = [persistBill(db, { date, total: base })];
          gaps.forEach((g, i) => {
            date = addDays(date, g);
            ids.push(persistBill(db, { date, total: i === gaps.length - 1 ? last : base }));
          });
          for (let i = 0; i < reruns; i++) for (const id of ids) detectRecurring(db, id);

          const alerts = hikeAlerts(db);
          expect(alerts).toHaveLength(1);
          const lastId = ids[ids.length - 1];
          expect(alerts[0]).toMatchObject({ receipt_id: lastId, delta_minor: last - base, related_receipt_id: ids[ids.length - 2] });
          expect(hikeRow(db, lastId)).toMatchObject({ is_recurring: 1, price_hike_detected: 1, price_hike_delta_minor: last - base });
          for (const id of ids.slice(0, -1)) expect(hikeRow(db, id).price_hike_detected).toBe(0);
          // The first invoice has no prior, and every later one sits in a band.
          expect(hikeRow(db, ids[0]).is_recurring).toBe(0);
          for (const id of ids.slice(1)) expect(hikeRow(db, id).is_recurring).toBe(1);
        } finally {
          db.close();
        }
      }),
    );
  });

  it('a single receipt gives no alert', () => {
    fc.assert(
      fc.property(startDate, fc.integer({ min: 1, max: 1e9 }), (date, total) => {
        const db = freshDb();
        try {
          const id = persistBill(db, { date, total });
          detectRecurring(db, id);
          expect(hikeAlerts(db)).toEqual([]);
          expect(hikeRow(db, id)).toMatchObject({ is_recurring: 0, price_hike_detected: 0 });
        } finally {
          db.close();
        }
      }),
    );
  });

  it('of two receipts in one series, the later is flagged only when the gap is in a band and the price rose', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 400 }), fc.integer({ min: 1, max: 1e9 }), fc.integer({ min: 1, max: 1e9 }), startDate, (gap, base, bump, start) => {
        const db = freshDb();
        try {
          persistBill(db, { date: start, total: base });
          const later = persistBill(db, { date: addDays(start, gap), total: base + bump });
          expect(hikeRow(db, later).price_hike_detected === 1).toBe(inBand(gap));
          expect(hikeAlerts(db).length).toBe(inBand(gap) ? 1 : 0);
          expect(cadenceFor(gap) !== null).toBe(inBand(gap));
        } finally {
          db.close();
        }
      }),
    );
  });

  it('the result does not depend on the order the two receipts are stored in', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 400 }), fc.integer({ min: 1, max: 1e9 }), fc.integer({ min: 1, max: 1e9 }), fc.boolean(), startDate, (gap, base, bump, laterFirst, start) => {
        const db = freshDb();
        try {
          const early = { date: start, total: base };
          const late = { date: addDays(start, gap), total: base + bump };
          let laterId: number;
          if (laterFirst) {
            laterId = persistBill(db, late);
            persistBill(db, early);
          } else {
            persistBill(db, early);
            laterId = persistBill(db, late);
          }
          expect(hikeRow(db, laterId).price_hike_detected === 1).toBe(inBand(gap));
          expect(hikeAlerts(db).length).toBe(inBand(gap) ? 1 : 0);
        } finally {
          db.close();
        }
      }),
    );
  });
});
