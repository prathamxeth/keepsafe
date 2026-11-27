import type { Database } from 'better-sqlite3';
import { createDb } from '@/lib/db/connection';

/**
 * A migrated, empty, in-memory database from the connection factory.
 * It is never seeded and never the `getDb()` singleton, so every test starts
 * with zero rows. Tests pass the returned handle as `db` and close it when done.
 */
export function freshDb(): Database {
  return createDb(':memory:');
}
