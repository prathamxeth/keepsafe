// Logic of GET /api/vault/version. It lives here because a Next.js route file may only export GET,
// runtime and similar config names. `db` is injectable for tests.
import type { Database } from 'better-sqlite3';
import { getDb } from '../db/connection';
import { getVaultVersion } from '../db/queries';

export interface VaultDeps {
  db?: Database;
}

/** `{ version }`, an opaque marker that LiveRefresh polls every 3 s. Never cached. */
export function handleVaultVersion(deps: VaultDeps = {}): Response {
  return Response.json({ version: getVaultVersion(deps.db ?? getDb()) }, { headers: { 'Cache-Control': 'no-store' } });
}
