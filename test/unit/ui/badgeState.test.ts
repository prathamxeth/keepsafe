// Task 6.9: the countdown badge rule.
import { describe, expect, it } from 'vitest';
import { AMBER_WITHIN_DAYS, badgeTone, countdownLabel, daysLeft, todayUtc } from '@/components/badgeState';

describe('badgeTone', () => {
  it('is emerald above 14 days, amber at 14 or fewer including the last day, and muted once passed', () => {
    expect(AMBER_WITHIN_DAYS).toBe(14);
    expect(badgeTone(15)).toBe('emerald');
    expect(badgeTone(14)).toBe('amber');
    expect(badgeTone(1)).toBe('amber');
    expect(badgeTone(0)).toBe('amber');
    expect(badgeTone(-1)).toBe('muted');
    expect(badgeTone(-400)).toBe('muted');
    expect(badgeTone(365)).toBe('emerald');
  });

  it('rejects a day count that is not an integer', () => {
    for (const bad of [1.5, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => badgeTone(bad), String(bad)).toThrow(RangeError);
  });
});

describe('daysLeft and countdownLabel', () => {
  it('counts whole calendar days, across a leap day and a year end', () => {
    expect(daysLeft('2024-03-01', '2024-03-15')).toBe(14);
    expect(daysLeft('2024-02-28', '2024-03-01')).toBe(2); // 2024-02-29 in between
    expect(daysLeft('2023-12-31', '2024-01-01')).toBe(1);
    expect(daysLeft('2024-03-15', '2024-03-15')).toBe(0);
    expect(daysLeft('2024-03-16', '2024-03-15')).toBe(-1);
  });

  it('labels the count', () => {
    expect(countdownLabel(15)).toBe('15 days left');
    expect(countdownLabel(1)).toBe('1 day left');
    expect(countdownLabel(0)).toBe('Last day');
    expect(countdownLabel(-1)).toBe('Expired');
  });
});

describe('todayUtc', () => {
  it('takes the UTC calendar date, whatever the local time zone', () => {
    expect(todayUtc(new Date('2026-11-24T23:59:59.999Z'))).toBe('2026-11-24');
    expect(todayUtc(new Date('2026-11-25T00:00:00.000Z'))).toBe('2026-11-25');
  });
});
