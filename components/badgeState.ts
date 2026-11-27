// The countdown badge rule (design: Theme). The 14-day cutoff is a UI constant, not stored data.
import { daysBetween, type DateOnly } from '@/lib/deadlines';

/** At this many days left or fewer, a deadline shows amber instead of emerald. */
export const AMBER_WITHIN_DAYS = 14;

export type BadgeTone = 'emerald' | 'amber' | 'muted';

/**
 * Emerald above 14 days left, amber at 14 or fewer (the deadline day itself, 0, included, because
 * a return deadline is the last day a return is allowed), muted once the deadline has passed.
 */
export function badgeTone(daysLeft: number): BadgeTone {
  if (!Number.isInteger(daysLeft)) throw new RangeError(`daysLeft must be an integer, got ${daysLeft}`);
  if (daysLeft < 0) return 'muted';
  return daysLeft <= AMBER_WITHIN_DAYS ? 'amber' : 'emerald';
}

/** Whole days from today to the deadline: 0 on the deadline day, negative once it has passed. */
export function daysLeft(today: DateOnly, deadline: DateOnly): number {
  return daysBetween(today, deadline);
}

export function countdownLabel(daysLeftValue: number): string {
  if (daysLeftValue < 0) return 'Expired';
  if (daysLeftValue === 0) return 'Last day';
  return daysLeftValue === 1 ? '1 day left' : `${daysLeftValue} days left`;
}

/** Today in UTC, the same clock the calendar and ask routes use. */
export function todayUtc(now: Date = new Date()): DateOnly {
  return now.toISOString().slice(0, 10);
}
