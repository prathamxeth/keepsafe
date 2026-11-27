import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { Database as Db } from 'better-sqlite3';
import { DB_PATH } from '@/lib/config';
import { migrate } from '@/lib/db/migrate';
import { seedVault } from '@/lib/db/seed';

/**
 * Opens a database, sets the pragmas, and runs pending migrations.
 * Accepts `:memory:`. It never seeds, so a database from here starts empty.
 * Tests use this factory (through `freshDb()`).
 */
export function createDb(filename: string, migrationsDir?: string): Db {
  if (filename !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(filename)), { recursive: true });
  }
  const db = new Database(filename);
  try {
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma('synchronous = NORMAL');
    db.pragma('busy_timeout = 5000');
    migrate(db, migrationsDir);
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}

// The handle lives on globalThis so Next.js dev reloads do not leak connections.
const globalForDb = globalThis as typeof globalThis & { __papertrailDb?: Db };

/**
 * The process-wide database at `DB_PATH`, created and migrated on first use. When
 * `PAPERTRAIL_DEMO_MODE=true`, seeds the four sample receipts when the vault is empty; in all
 * other cases the vault starts empty so a fresh install shows a clean slate.
 */
export function getDb(): Db {
  if (!globalForDb.__papertrailDb) {
    const db = createDb(DB_PATH);
    if ((process.env.PAPERTRAIL_DEMO_MODE ?? '').toLowerCase() === 'true') {
      try {
        seedVault(db);
      } catch (err) {
        // Sample data must never make the vault unusable. The seed is all or nothing, so no partial
        // rows remain, and it is tried again on the next start because `receipts` is still empty.
        console.error('[papertrail] seeding the sample receipts failed:', err);
      }
    }
    globalForDb.__papertrailDb = db;
  }
  return globalForDb.__papertrailDb;
}
