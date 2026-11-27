import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Validates: Requirements 2.3

const KEYS = [
  'INBOX_DIR',
  'PAPERTRAIL_DB_PATH',
  'CONFIDENCE_THRESHOLD',
  'PRICE_HIKE_THRESHOLD_PCT',
] as const;

let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = {};
  for (const key of KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  vi.resetModules();
});

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  vi.resetModules();
});

async function loadConfig() {
  return import('@/lib/config');
}

describe('lib/config defaults', () => {
  it('uses documented defaults when no env vars are set', async () => {
    const config = await loadConfig();
    expect(config.INBOX_DIR).toBe('./inbox-drop');
    expect(config.DB_PATH).toBe('./data/papertrail.db');
    expect(config.MAX_INGEST_BYTES).toBe(10 * 1024 * 1024);
    expect(config.CONFIDENCE_THRESHOLD).toBe(80);
    expect(config.PRICE_HIKE_THRESHOLD_PCT).toBe(0);
  });

  it('honours PAPERTRAIL_DB_PATH and INBOX_DIR overrides', async () => {
    process.env.PAPERTRAIL_DB_PATH = ':memory:';
    process.env.INBOX_DIR = '/tmp/inbox';
    const config = await loadConfig();
    expect(config.DB_PATH).toBe(':memory:');
    expect(config.INBOX_DIR).toBe('/tmp/inbox');
  });

  it.each(['0', '15', '1000'])('accepts PRICE_HIKE_THRESHOLD_PCT=%s', async (value) => {
    process.env.PRICE_HIKE_THRESHOLD_PCT = value;
    const config = await loadConfig();
    expect(config.PRICE_HIKE_THRESHOLD_PCT).toBe(Number(value));
  });
});

describe('lib/config invalid PRICE_HIKE_THRESHOLD_PCT', () => {
  it.each(['-1', '1001', '1.5', 'abc'])('throws for %s', async (value) => {
    process.env.PRICE_HIKE_THRESHOLD_PCT = value;
    await expect(loadConfig()).rejects.toThrow(/PRICE_HIKE_THRESHOLD_PCT/);
  });
});
