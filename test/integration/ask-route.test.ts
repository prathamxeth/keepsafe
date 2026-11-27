import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ingestFile } from '@/lib/ingest/ingestFile';
import { fixtureBytes } from '../helpers/fixtures';
import { freshDb } from '../helpers/db';

const validBody = () => JSON.stringify({ question: 'When does my headphones warranty expire?' });

// The route calls getDb(). Mock that one dependency so the route itself is tested without a
// process-global database or a file under ./data.
describe('POST /api/ask route', () => {
  afterEach(() => {
    vi.doUnmock('@/lib/db/connection');
    vi.resetModules();
  });

  it('returns 200 for an answered question', async () => {
    const db = freshDb();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-ask-route-'));
    try {
      await ingestFile({
        bytes: fixtureBytes('electronics-warranty'),
        filename: 'electronics.txt',
        source: 'upload',
        db,
        deps: { vaultDir: path.join(root, 'v'), inboxDir: path.join(root, 'i') },
      });
      vi.doMock('@/lib/db/connection', () => ({ getDb: () => db }));
      const route = await import('@/app/api/ask/route');
      const res = await route.POST(new Request('http://localhost/api/ask', { method: 'POST', body: validBody() }));
      expect(res.status).toBe(200);
      expect((await res.json() as { status: string }).status).toBe('answered');
      expect(Object.keys(route).sort()).toEqual(['POST', 'runtime']);
    } finally {
      db.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('returns 400 for invalid JSON without needing the database', async () => {
    vi.doMock('@/lib/db/connection', () => ({ getDb: () => { throw new Error('must not open db'); } }));
    const route = await import('@/app/api/ask/route');
    const res = await route.POST(new Request('http://localhost/api/ask', { method: 'POST', body: '{bad' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'invalid_request' });
  });

  it('returns 500 internal_error for an unexpected database exception', async () => {
    vi.doMock('@/lib/db/connection', () => ({ getDb: () => { throw new Error('database exploded'); } }));
    const route = await import('@/app/api/ask/route');
    const res = await route.POST(new Request('http://localhost/api/ask', { method: 'POST', body: validBody() }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'internal_error' });
  });
});
