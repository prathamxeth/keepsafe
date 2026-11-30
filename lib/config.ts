// Environment settings for PaperTrail.
// Values are read once, when this module is first imported.
// An invalid numeric setting throws immediately. It never falls back to a default.

function readPath(name: string, fallback: string): string {
  const raw = process.env[name];
  return raw === undefined || raw === '' ? fallback : raw;
}

function readInteger(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  // Digits only: rejects '', ' 5', '-1', '1.5', '1e2', '+5', 'abc'.
  if (!/^\d+$/.test(raw)) {
    throw new Error(
      `Invalid ${name}: ${JSON.stringify(raw)}. Expected an integer from ${min} to ${max}.`,
    );
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(
      `Invalid ${name}: ${JSON.stringify(raw)}. Expected an integer from ${min} to ${max}.`,
    );
  }
  return value;
}

/** Watched folder. Quarantined files go to `<INBOX_DIR>/.failed/`. */
export const INBOX_DIR: string = readPath('INBOX_DIR', './inbox-drop');

/** Where stored copies of ingested files live: `<VAULT_DIR>/<sha256>.<ext>`. */
export const VAULT_DIR: string = readPath('PAPERTRAIL_VAULT_DIR', './data/vault');
/** SQLite file path. `PAPERTRAIL_DB_PATH` overrides it (`:memory:` is allowed). */
export const DB_PATH: string = readPath('PAPERTRAIL_DB_PATH', './data/papertrail.db');

/** Largest accepted document, in bytes (10 MB). */
export const MAX_INGEST_BYTES: number = 10 * 1024 * 1024;

/** Most document bytes one ingest request may carry in total, across every file and attachment (25 MiB). */
export const MAX_REQUEST_BYTES: number = 25 * 1024 * 1024;

/** Extraction confidence (0 to 100) below which the next fallback tier runs. */
export const CONFIDENCE_THRESHOLD: number = readInteger('CONFIDENCE_THRESHOLD', 80, 0, 100);

/** Minimum percentage increase that counts as a price hike. Integer from 0 to 1000. */
export const PRICE_HIKE_THRESHOLD_PCT: number = readInteger('PRICE_HIKE_THRESHOLD_PCT', 0, 0, 1000);
