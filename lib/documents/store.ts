// A minimal async SQL interface, so the Personal Vault is written once and runs on both runtimes:
// better-sqlite3 locally (synchronous, wrapped here) and Cloudflare D1. Every value is a positional
// binding, never interpolated into the SQL text.
import type { Database } from 'better-sqlite3';
import type { D1Database } from '@/lib/db/driver';

export interface SqlStore {
  all<T>(sql: string, params?: readonly unknown[]): Promise<T[]>;
  first<T>(sql: string, params?: readonly unknown[]): Promise<T | null>;
  run(sql: string, params?: readonly unknown[]): Promise<{ lastId: number }>;
}

export function localStore(db: Database): SqlStore {
  return {
    async all<T>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
      return db.prepare(sql).all(...params) as T[];
    },
    async first<T>(sql: string, params: readonly unknown[] = []): Promise<T | null> {
      return (db.prepare(sql).get(...params) as T | undefined) ?? null;
    },
    async run(sql: string, params: readonly unknown[] = []): Promise<{ lastId: number }> {
      return { lastId: Number(db.prepare(sql).run(...params).lastInsertRowid) };
    },
  };
}

export function d1Store(db: D1Database): SqlStore {
  return {
    async all<T>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
      return (await db.prepare(sql).bind(...params).all<T>()).results;
    },
    async first<T>(sql: string, params: readonly unknown[] = []): Promise<T | null> {
      return (await db.prepare(sql).bind(...params).first<T>()) ?? null;
    },
    async run(sql: string, params: readonly unknown[] = []): Promise<{ lastId: number }> {
      const result = await db.prepare(sql).bind(...params).run();
      return { lastId: Number(result.meta?.last_row_id ?? 0) };
    },
  };
}

/** The store for the current runtime. Dynamic imports keep the native addon out of a Worker bundle. */
export async function openDocumentStore(): Promise<SqlStore> {
  const { isCloudflareRuntime } = await import('@/lib/db/driver');
  if (isCloudflareRuntime()) {
    const { ensureCloudDatabase } = await import('@/lib/cloud/bootstrap');
    return d1Store(await ensureCloudDatabase());
  }
  const { getDb } = await import('@/lib/db/connection');
  return localStore(getDb());
}
