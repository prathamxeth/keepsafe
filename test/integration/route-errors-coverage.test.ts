// Route error branches needed for the configured 80% app/api route coverage threshold. The route
// files stay thin; these tests mock only their lib/api implementation to exercise the catch block.
// The Cloudflare-runtime branch is exercised by stubbing PAPERTRAIL_RUNTIME=cloudflare.
import { afterEach, describe, expect, it, vi } from 'vitest';

function reset(): void {
  vi.doUnmock('@/lib/api/shareTarget');
  vi.doUnmock('@/lib/api/calendar');
  vi.doUnmock('@/lib/cloud/api');
  vi.doUnmock('@/lib/cloud/calendar');
  vi.doUnmock('@/lib/cloud/bootstrap');
  vi.doUnmock('@/lib/db/cloudQueries');
  vi.doUnmock('@/lib/db/driver');
  vi.doUnmock('@/lib/api/vault');
  vi.unstubAllEnvs();
  vi.resetModules();
}

afterEach(reset);

describe('share-target route', () => {
  it('returns the implementation response, and exports only what Next.js allows', async () => {
    vi.doMock('@/lib/api/shareTarget', () => ({ handleShareTarget: async () => new Response(null, { status: 303 }) }));
    const route = await import('@/app/api/ingest/share-target/route');
    expect(Object.keys(route).sort()).toEqual(['POST', 'runtime']);
    expect(route.runtime).toBe('nodejs');
    expect((await route.POST(new Request('http://localhost', { method: 'POST' }))).status).toBe(303);
  });

  it('maps an unexpected implementation error to 500', async () => {
    vi.doMock('@/lib/api/shareTarget', () => ({ handleShareTarget: async () => { throw new Error('boom'); } }));
    const route = await import('@/app/api/ingest/share-target/route');
    const response = await route.POST(new Request('http://localhost', { method: 'POST' }));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'internal_error' });
  });

  it('calls the Cloudflare handler when PAPERTRAIL_RUNTIME=cloudflare', async () => {
    vi.stubEnv('PAPERTRAIL_RUNTIME', 'cloudflare');
    vi.doMock('@/lib/cloud/api', () => ({ handleCloudShareTarget: async () => new Response(null, { status: 303 }) }));
    const route = await import('@/app/api/ingest/share-target/route');
    expect((await route.POST(new Request('http://localhost', { method: 'POST' }))).status).toBe(303);
  });
});

describe('calendar routes', () => {
  it('maps an unexpected bulk-calendar error to 500', async () => {
    // The route calls handleScopedCalendar (which delegates to handleBulkCalendar for the default
    // scope), so the mock must throw from that name for this test to reach the catch block.
    vi.doMock('@/lib/api/calendar', () => ({ handleBulkCalendar: () => { throw new Error('boom'); }, handleScopedCalendar: async () => { throw new Error('boom'); } }));
    const route = await import('@/app/api/calendar.ics/route');
    expect((await route.GET(new Request('http://localhost'))).status).toBe(500);
  });

  it('calls the Cloudflare handler for bulk calendar when PAPERTRAIL_RUNTIME=cloudflare', async () => {
    vi.stubEnv('PAPERTRAIL_RUNTIME', 'cloudflare');
    vi.doMock('@/lib/cloud/calendar', () => ({ handleCloudBulkCalendar: async () => new Response('BEGIN:VCALENDAR', { status: 200 }) }));
    const route = await import('@/app/api/calendar.ics/route');
    expect((await route.GET(new Request('http://localhost'))).status).toBe(200);
  });

  it('maps an unexpected receipt-calendar error to 500', async () => {
    vi.doMock('@/lib/api/calendar', () => ({ handleReceiptCalendar: () => { throw new Error('boom'); } }));
    const route = await import('@/app/api/receipts/[id]/calendar.ics/route');
    const response = await route.GET(new Request('http://localhost'), { params: Promise.resolve({ id: '1' }) });
    expect(response.status).toBe(500);
  });

  it('calls the Cloudflare handler for receipt calendar when PAPERTRAIL_RUNTIME=cloudflare', async () => {
    vi.stubEnv('PAPERTRAIL_RUNTIME', 'cloudflare');
    vi.doMock('@/lib/cloud/calendar', () => ({ handleCloudReceiptCalendar: async () => new Response(null, { status: 404 }) }));
    const route = await import('@/app/api/receipts/[id]/calendar.ics/route');
    const response = await route.GET(new Request('http://localhost'), { params: Promise.resolve({ id: '999' }) });
    expect(response.status).toBe(404);
  });
});

describe('upload route', () => {
  it('calls the Cloudflare upload handler when PAPERTRAIL_RUNTIME=cloudflare', async () => {
    vi.stubEnv('PAPERTRAIL_RUNTIME', 'cloudflare');
    vi.doMock('@/lib/cloud/api', () => ({ handleCloudUpload: async () => Response.json({ results: [] }, { status: 400 }) }));
    const route = await import('@/app/api/ingest/upload/route');
    expect((await route.POST(new Request('http://localhost', { method: 'POST' }))).status).toBe(400);
  });
});

describe('email route', () => {
  it('calls the Cloudflare email handler when PAPERTRAIL_RUNTIME=cloudflare', async () => {
    vi.stubEnv('PAPERTRAIL_RUNTIME', 'cloudflare');
    vi.doMock('@/lib/cloud/api', () => ({ handleCloudEmail: async () => Response.json({ error: 'invalid_request' }, { status: 400 }) }));
    const route = await import('@/app/api/ingest/email/route');
    expect((await route.POST(new Request('http://localhost', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }))).status).toBe(400);
  });
});

describe('vault version route', () => {
  it('calls the Cloudflare version handler when PAPERTRAIL_RUNTIME=cloudflare', async () => {
    vi.stubEnv('PAPERTRAIL_RUNTIME', 'cloudflare');
    vi.doMock('@/lib/cloud/bootstrap', () => ({ ensureCloudDatabase: async () => ({}) }));
    vi.doMock('@/lib/db/cloudQueries', () => ({ cloudVaultVersion: async () => '1.1.1.1' }));
    const route = await import('@/app/api/vault/version/route');
    const res = await route.GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ version: '1.1.1.1' });
  });
});
