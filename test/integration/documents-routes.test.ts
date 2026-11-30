// The /api/documents route files stay thin: each calls its lib/api handler and maps an unexpected
// error to 500. These tests mock only that handler, as route-errors-coverage.test.ts does.
//
// The routes carry no Vault Password. There is no unlock POST and no reveal route: the browser unwraps the key from the
// stored key record and decrypts the ciphertext these routes return.
import fs from 'node:fs';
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
    vi.doMock('@/lib/api/documents', () => ({ handleListDocuments: ok, handleCreateEncryptedDocument: ok }));
    const route = await import('@/app/api/documents/route');
    expect(Object.keys(route).sort()).toEqual(['GET', 'POST', 'runtime']);
    expect(route.runtime).toBe('nodejs');
    expect((await route.GET(new Request('http://localhost'))).status).toBe(200);
    expect((await route.POST(req())).status).toBe(200);
  });

  it('maps an unexpected error to a bare 500 that leaks nothing', async () => {
    vi.doMock('@/lib/api/documents', () => ({ handleListDocuments: boom, handleCreateEncryptedDocument: boom }));
    const route = await import('@/app/api/documents/route');
    for (const res of [await route.GET(new Request('http://localhost')), await route.POST(req())]) {
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: 'internal_error' });
    }
  });
});

describe('/api/documents/unlock', () => {
  it('only reports whether a safe exists, and maps an error to 500', async () => {
    vi.doMock('@/lib/api/documents', () => ({ handleVaultStatus: ok }));
    let route = await import('@/app/api/documents/unlock/route');
    expect(Object.keys(route).sort()).toEqual(['GET', 'runtime']);
    expect((await route.GET(new Request('http://localhost'))).status).toBe(200);
    vi.doUnmock('@/lib/api/documents');
    vi.resetModules();
    vi.doMock('@/lib/api/documents', () => ({ handleVaultStatus: boom }));
    route = await import('@/app/api/documents/unlock/route');
    expect((await route.GET(new Request('http://localhost'))).status).toBe(500);
  });
});

describe('/api/documents/[id]/file', () => {
  it('passes the id to the handler, offers GET only, and maps an error to 500', async () => {
    const seen: string[] = [];
    vi.doMock('@/lib/api/documents', () => ({
      handleEncryptedDocumentFile: async (_r: Request, id: string) => (seen.push(`file:${id}`), ok()),
    }));
    let file = await import('@/app/api/documents/[id]/file/route');
    expect(Object.keys(file).sort()).toEqual(['GET', 'runtime']);
    expect((await file.GET(new Request('http://localhost'), params)).status).toBe(200);
    expect(seen).toEqual(['file:1']);

    vi.doUnmock('@/lib/api/documents');
    vi.resetModules();
    vi.doMock('@/lib/api/documents', () => ({ handleEncryptedDocumentFile: boom }));
    file = await import('@/app/api/documents/[id]/file/route');
    const failed = await file.GET(new Request('http://localhost'), params);
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ error: 'internal_error' });
  });

  it('has no reveal route, because details are decrypted in the browser', () => {
    expect(fs.existsSync('app/api/documents/[id]/route.ts')).toBe(false);
  });
});
