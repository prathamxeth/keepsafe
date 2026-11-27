import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';

// Validates: Requirements 2.3

const originalRuns = process.env.FC_RUNS;

afterEach(() => {
  if (originalRuns === undefined) delete process.env.FC_RUNS;
  else process.env.FC_RUNS = originalRuns;
  vi.resetModules();
});

/** Re-runs the setup file with the given FC_RUNS and returns the resulting global numRuns. */
async function numRunsWith(fcRuns: string | undefined): Promise<number | undefined> {
  vi.resetModules();
  if (fcRuns === undefined) delete process.env.FC_RUNS;
  else process.env.FC_RUNS = fcRuns;
  // Import fast-check after the reset so we read the same instance the setup file configures.
  const freshFc = (await import('fast-check')).default;
  await import('../setup/fc');
  return freshFc.readConfigureGlobal().numRuns;
}

describe('fast-check global configuration', () => {
  it('uses at least 100 runs in the current test environment', () => {
    expect(fc.readConfigureGlobal().numRuns).toBeGreaterThanOrEqual(100);
  });

  it('uses at least 100 runs when FC_RUNS is unset', async () => {
    expect(await numRunsWith(undefined)).toBeGreaterThanOrEqual(100);
  });

  it('keeps at least 100 runs when FC_RUNS=10', async () => {
    expect(await numRunsWith('10')).toBeGreaterThanOrEqual(100);
  });

  it('keeps at least 100 runs when FC_RUNS is not a number', async () => {
    expect(await numRunsWith('abc')).toBeGreaterThanOrEqual(100);
  });

  it('raises the run count when FC_RUNS is above 100', async () => {
    expect(await numRunsWith('250')).toBe(250);
  });
});
