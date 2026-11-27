import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { handleLlmsTxt, LLMS_TXT } from '@/lib/api/llms';

describe('GET /llms.txt', () => {
  it('is markdown that names the purpose, every public endpoint and the schema', async () => {
    const res = handleLlmsTxt();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
    const body = await res.text();
    expect(body).toBe(LLMS_TXT);
    // llmstxt.org: an H1 with the name, then a blockquote summary.
    expect(body.startsWith('# PaperTrail\n\n> ')).toBe(true);
    for (const endpoint of ['/receipts/', '/api/ask', '/api/calendar.ics', '/manifest.webmanifest', '/api/vault/version', '/api/ingest/upload', '/api/ingest/email', '/api/ingest/share-target']) {
      expect(body, endpoint).toContain(endpoint);
    }
    for (const field of ['amount_minor', 'needs_review', 'IngestResult', 'Citation', 'cross_origin_forbidden']) expect(body, field).toContain(field);
  });

  it('links only to same-origin paths that exist in the app', () => {
    const links = [...LLMS_TXT.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]);
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      // A same-origin path: "/" or "/x", never a protocol-relative "//host" or an absolute URL.
      expect(link, link).toMatch(/^\/(?!\/)/);
      // Every linked page or route has a source file (dynamic receipt ids map to [id]).
      const segment = link === '/' ? 'page.tsx' : link.replace(/^\/receipts\/\d+$/, '/receipts/[id]').slice(1);
      const candidates = [path.join('app', segment, 'page.tsx'), path.join('app', segment, 'route.ts'), path.join('app', segment)];
      if (link === '/manifest.webmanifest') candidates.push(path.join('app', 'manifest.ts'));
      expect(candidates.some((p) => existsSync(p)), `${link} has no page or route`).toBe(true);
    }
  });

  it('is served by a route that exports only GET and runtime', async () => {
    const route = await import('@/app/llms.txt/route');
    expect(Object.keys(route).sort()).toEqual(['GET', 'runtime']);
    expect(route.runtime).toBe('nodejs');
    expect(await route.GET().text()).toBe(LLMS_TXT);
  });
});
