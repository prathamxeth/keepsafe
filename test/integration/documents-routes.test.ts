// The /api/documents route files stay thin: each calls its lib/api handler and maps an unexpected
// error to 500. These tests mock only that handler, as route-errors-coverage.test.ts does.
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.doUnmock('@/lib/api/documents');
  vi.resetModules();
});

const ok = (): Response => Response.json({ ok: true }, { status: 200 });
const boom = (): never => {
  throw new Error('boom');
};
const params = { params: Promise.resolve({ id: '1' }) };
const req = (): Request => new Request('http://localhost', { method: 'POST' });

describe('/api/documents', () => {
  it('exports only the names Next.js allows, and returns the handler response', async () => {
    vi.doMock('@/lib/api/documents', () => ({ handleListDocuments: ok, handleCreateDocument: ok }));
    const route = await import('@/app/api/documents/route');
    expect(Object.keys(route).sort()).toEqual(['GET', 'POST', 'runtime']);
    expect(route.runtime).toBe('nodejs');
    expect((await route.GET(new Request('http://localhost'))).status).toBe(200);
    expect((await route.POST(req())).status).toBe(200);
  });

  it('maps an unexpected error to a bare 500 that leaks nothing', async () => {
    vi.doMock('@/lib/api/documents', () => ({ handleListDocuments: boom, handleCreateDocument: boom }));
    const route = await import('@/app/api/documents/route');
    for (const res of [await route.GET(new Request('http://localhost')), await route.POST(req())]) {
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: 'internal_error' });
    }
  });
});

describe('/api/documents/unlock', () => {
  it('returns the handler response, and maps an error to 500', async () => {
    vi.doMock('@/lib/api/documents', () => ({ handleVaultStatus: ok, handleUnlock: ok }));
    let route = await import('@/app/api/documents/unlock/route');
    expect(Object.keys(route).sort()).toEqual(['GET', 'POST', 'runtime']);
    expect((await route.GET()).status).toBe(200);
    expect((await route.POST(req())).status).toBe(200);
    vi.doUnmock('@/lib/api/documents');
    vi.resetModules();
    vi.doMock('@/lib/api/documents', () => ({ handleVaultStatus: boom, handleUnlock: boom }));
    route = await import('@/app/api/documents/unlock/route');
    expect((await route.GET()).status).toBe(500);
    expect((await route.POST(req())).status).toBe(500);
  });
});

describe('/api/documents/[id] and /file', () => {
  it('pass the id to the handler and map an error to 500', async () => {
    const seen: string[] = [];
    vi.doMock('@/lib/api/documents', () => ({
      handleRevealDocument: async (_r: Request, id: string) => (seen.push(`reveal:${id}`), ok()),
      handleDocumentFile: async (_r: Request, id: string) => (seen.push(`file:${id}`), ok()),
    }));
    let reveal = await import('@/app/api/documents/[id]/route');
    let file = await import('@/app/api/documents/[id]/file/route');
    expect(Object.keys(reveal).sort()).toEqual(['POST', 'runtime']);
    expect(Object.keys(file).sort()).toEqual(['GET', 'POST', 'runtime']);
    expect((await reveal.POST(req(), params)).status).toBe(200);
    expect((await file.POST(req(), params)).status).toBe(200);
    expect(seen).toEqual(['reveal:1', 'file:1']);

    vi.doUnmock('@/lib/api/documents');
    vi.resetModules();
    vi.doMock('@/lib/api/documents', () => ({ handleRevealDocument: boom, handleDocumentFile: boom }));
    reveal = await import('@/app/api/documents/[id]/route');
    file = await import('@/app/api/documents/[id]/file/route');
    expect((await reveal.POST(req(), params)).status).toBe(500);
    expect((await file.POST(req(), params)).status).toBe(500);
  });
});
