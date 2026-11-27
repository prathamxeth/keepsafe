// Loads receipt fixtures from test/fixtures/receipts/.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DIR = fileURLToPath(new URL('../fixtures/receipts/', import.meta.url));

export const FIXTURE_NAMES = [
  'electronics-warranty',
  'restaurant-split',
  'streaming-earlier',
  'streaming-latest',
  'edge-unreadable-total',
  'edge-imbalance-2',
  'edge-jpy',
  'edge-kwd',
  'edge-european-comma',
  'edge-leap-day',
  'edge-dec31',
  'edge-standard-return',
  'edge-no-merchant',
] as const;
export type FixtureName = (typeof FIXTURE_NAMES)[number];

/** The exact bytes of a fixture (what ingestion hashes). */
export function fixtureBytes(name: FixtureName): Buffer {
  return readFileSync(`${DIR}${name}.txt`);
}
