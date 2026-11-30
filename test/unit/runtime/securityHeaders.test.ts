import { afterEach, describe, expect, it, vi } from 'vitest';

async function loadHeaders(): Promise<Record<string, string>> {
  vi.resetModules();
  const config = (await import('../../../next.config.mjs')).default as { headers: () => Promise<Array<{ source: string; headers: Array<{ key: string; value: string }> }>> };
  const rules = await config.headers();
  expect(rules).toHaveLength(1);
  expect(rules[0].source).toBe('/:path*');
  return Object.fromEntries(rules[0].headers.map((h) => [h.key, h.value]));
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('global security headers (next.config.mjs)', () => {
  it('sets the requested fixed headers on every route', async () => {
    const headers = await loadHeaders();
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['X-Frame-Options']).toBe('DENY');
    expect(headers['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(headers['Permissions-Policy']).toBe('camera=(self), microphone=(), geolocation=()');
    expect(headers['Strict-Transport-Security']).toBe('max-age=63072000; includeSubDomains; preload');
  });

  it('sends a CSP that locks down framing, plugins and base URLs and limits network calls to self and Gemini', async () => {
    const csp = (await loadHeaders())['Content-Security-Policy'];
    const directives = new Map(csp.split('; ').map((d) => [d.split(' ')[0], d.split(' ').slice(1)]));
    expect(directives.get('default-src')).toEqual(["'self'"]);
    expect(directives.get('frame-ancestors')).toEqual(["'none'"]);
    expect(directives.get('object-src')).toEqual(["'none'"]);
    expect(directives.get('base-uri')).toEqual(["'self'"]);
    expect(directives.get('connect-src')).toEqual(["'self'", 'https://generativelanguage.googleapis.com']);
    // Next's inline bootstrap scripts and the app's inline styles need these.
    expect(directives.get('script-src')).toContain("'unsafe-inline'");
    expect(directives.get('style-src')).toContain("'unsafe-inline'");
    // Document downloads are blob: URLs.
    expect(directives.get('img-src')).toContain('blob:');
    // No directive may allow an arbitrary origin.
    expect(csp).not.toMatch(/(^|\s)\*(\s|;|$)/);
    expect(csp).not.toContain('http:');
  });

  it("allows 'unsafe-eval' for next dev only, never in a production build", async () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect((await loadHeaders())['Content-Security-Policy']).not.toContain('unsafe-eval');
    vi.stubEnv('NODE_ENV', 'development');
    expect((await loadHeaders())['Content-Security-Policy']).toContain("'unsafe-eval'");
  });
});
