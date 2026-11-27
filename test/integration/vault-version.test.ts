// Task 6.1: GET /api/vault/version, the change marker that LiveRefresh polls.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleVaultVersion } from '@/lib/api/vault';
import { freshDb } from '../helpers/db';
import { persistBill } from '../helpers/series';

describe('GET /api/vault/version', () => {
  afterEach(() => {
    vi.doUnmock('@/lib/db/connection');
    vi.resetModules();
  });

  it('returns the version as JSON, never cached, and follows changes', async () => {
    const db = freshDb();
    try {
      const res = handleVaultVersion({ db });
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('content-type')).toContain('application/json');
      expect(await res.json()).toEqual({ version: '0.0.0.0' });
      persistBill(db, { date: '2024-01-01', total: 100 });
      expect(await handleVaultVersion({ db }).json()).toEqual({ version: '1.1.0.0' });
    } finally {
      db.close();
    }
  });

  it('the route file reads the singleton and exports only what Next.js allows', async () => {
    const db = freshDb();
    try {
      vi.doMock('@/lib/db/connection', () => ({ getDb: () => db }));
      const route = await import('@/app/api/vault/version/route');
      expect(Object.keys(route).sort()).toEqual(['GET', 'runtime']);
      expect(route.runtime).toBe('nodejs');
      const res = await route.GET();
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ version: '0.0.0.0' });
    } finally {
      db.close();
    }
  });

  it('returns 500 internal_error, never cached, when the database fails', async () => {
    vi.doMock('@/lib/db/connection', () => ({
      getDb: () => {
        throw new Error('database exploded');
      },
    }));
    const route = await import('@/app/api/vault/version/route');
    const res = await route.GET();
    expect(res.status).toBe(500);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ error: 'internal_error' });
  });
});
