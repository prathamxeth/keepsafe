// Price-hike threshold. Integers only: no floats and no division in the decision.
// The product is computed with BigInt so it cannot exceed Number.MAX_SAFE_INTEGER.

/**
 * True when the new price is higher than the old one by at least `thresholdPct` percent.
 * Throws RangeError unless all three arguments are safe integers.
 */
export function isPriceHike(oldMinor: number, newMinor: number, thresholdPct: number): boolean {
  if (![oldMinor, newMinor, thresholdPct].every(Number.isSafeInteger)) throw new RangeError('non-integer');
  if (oldMinor <= 0 || newMinor <= oldMinor) return false; // an increase is required
  return BigInt(newMinor - oldMinor) * BigInt(100) >= BigInt(oldMinor) * BigInt(thresholdPct);
}

/** Display only: the increase in tenths of a percent, floored. 161 means 16.1%. */
export function percentTenths(oldMinor: number, newMinor: number): number {
  if (![oldMinor, newMinor].every(Number.isSafeInteger)) throw new RangeError('non-integer');
  if (oldMinor <= 0) throw new RangeError('old price must be positive');
  return Number((BigInt(newMinor - oldMinor) * BigInt(1000)) / BigInt(oldMinor));
}

/** "16.1" for 161, "-0.5" for -5. String arithmetic on the integer, no float. */
export function formatTenths(tenths: number): string {
  const sign = tenths < 0 ? '-' : '';
  const abs = Math.abs(tenths);
  return `${sign}${Math.floor(abs / 10)}.${abs % 10}`;
}
