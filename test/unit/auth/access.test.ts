import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { config, middleware } from '@/middleware';
import { isApiPath, isPublicPath } from '@/lib/auth/access';
import {
  MIN_TOKEN_LENGTH,
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  bearerToken,
  constantTimeEqual,
  parseTokenSetting,
  sessionValue,
} from '@/lib/auth/token';

const TOKEN = 'token-for-papertrail-123456';
type NextRequestInit = NonNullable<ConstructorParameters<typeof NextRequest>[1]>;

function request(path: string, init: NextRequestInit = {}): NextRequest {
  return new NextRequest(`http://vault.local:3000${path}`, init);
}

function enableToken(): void {
  vi.stubEnv('PAPERTRAIL_SHARE_TOKEN', TOKEN);
}

function cookieHeader(value: string): HeadersInit {
  return { cookie: `${SESSION_COOKIE}=${value}` };
}

beforeEach(() => {
  vi.stubEnv('PAPERTRAIL_SHARE_TOKEN', '');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('access-token primitives', () => {
  it('parses unset, valid and invalid token settings without constraining opaque token characters', () => {
    expect(parseTokenSetting(undefined)).toEqual({ mode: 'off' });
    expect(parseTokenSetting('   ')).toEqual({ mode: 'off' });
    expect(parseTokenSetting('x'.repeat(MIN_TOKEN_LENGTH - 1))).toMatchObject({ mode: 'invalid' });
    expect(parseTokenSetting('  abc def&ghi?jklmno  ')).toEqual({ mode: 'on', token: 'abc def&ghi?jklmno' });
  });

  it('parses Bearer credentials and compares opaque values without exposing raw cookie values', async () => {
    expect(bearerToken(null)).toBeNull();
    expect(bearerToken('Basic abc')).toBeNull();
    expect(bearerToken('bearer  abc.def ')).toBe('abc.def');
    await expect(constantTimeEqual('same', 'same')).resolves.toBe(true);
    await expect(constantTimeEqual('same', 'different')).resolves.toBe(false);

    const session = await sessionValue(TOKEN);
    expect(session).toMatch(/^[a-f0-9]{64}$/);
    expect(session).not.toContain(TOKEN);
    expect(await sessionValue(`${TOKEN}rotated`)).not.toBe(session);
  });
});

describe('middleware optional whole-app authentication', () => {
  it('uses a broad matcher and leaves requests alone while the token is unset', async () => {
    expect(config.matcher).toEqual(['/((?!_next/).*)']);
    const response = await middleware(request('/'));
    expect(response.status).toBe(200);
  });

  it('keeps framework assets and required public PWA assets public', async () => {
    enableToken();
    const paths = [
      '/_next/static/chunks/app.js',
      '/llms.txt',
      '/manifest.webmanifest',
      '/icon-192.png',
      '/icon-512.png',
      '/icon-maskable-512.png',
      '/icon.svg',
      '/bg-sky.jpg',
      '/favicon.ico',
      '/robots.txt',
    ];
    for (const path of paths) {
      expect(isPublicPath(path), path).toBe(true);
      expect((await middleware(request(path))).status, path).toBe(200);
    }
    expect(isPublicPath('/receipts/7')).toBe(false);
    expect(isApiPath('/api')).toBe(true);
    expect(isApiPath('/api/calendar.ics')).toBe(true);
    expect(isApiPath('/receipts/7')).toBe(false);
  });

  it('returns a JSON 401 for unauthenticated APIs and a token form for pages', async () => {
    enableToken();
    const api = await middleware(request('/api/calendar.ics'));
    expect(api.status).toBe(401);
    expect(api.headers.get('www-authenticate')).toBe('Bearer realm="PaperTrail"');
    expect(api.headers.get('cache-control')).toBe('no-store');
    expect(await api.json()).toEqual({ error: 'unauthorized' });

    const page = await middleware(request('/receipts/9'));
    expect(page.status).toBe(401);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(await page.text()).toContain('<form method="get" action="/receipts/9">');
    const loopbackHost = await middleware(request('/', { headers: { host: 'localhost:3000' } }));
    expect(loopbackHost.status).toBe(401);
  });

  it('accepts Bearer, x-papertrail-token and a valid hashed session cookie', async () => {
    enableToken();
    const bearer = await middleware(request('/api/ask', { headers: { authorization: `Bearer ${TOKEN}` } }));
    expect(bearer.status).toBe(200);
    const header = await middleware(request('/api/ask', { headers: { 'x-papertrail-token': TOKEN } }));
    expect(header.status).toBe(200);

    const cookie = await sessionValue(TOKEN);
    const session = await middleware(request('/receipts/8', { headers: cookieHeader(cookie) }));
    expect(session.status).toBe(200);
  });

  it('ignores a non-Bearer Authorization header, so a proxy scheme cannot override a valid session cookie', async () => {
    enableToken();
    const cookie = await sessionValue(TOKEN);
    const withCookie = await middleware(request('/receipts/8', { headers: { authorization: 'Basic dXNlcjpwYXNz', ...cookieHeader(cookie) } }));
    expect(withCookie.status).toBe(200);
    const withoutCookie = await middleware(request('/api/ask', { headers: { authorization: 'Basic dXNlcjpwYXNz' } }));
    expect(withoutCookie.status).toBe(401);
    const wrongBearer = await middleware(request('/api/ask', { headers: { authorization: 'Bearer wrong-token-value-1234', ...cookieHeader(cookie) } }));
    expect(wrongBearer.status).toBe(401);
  });

  it('rejects invalid cookies and explicitly supplied invalid query tokens', async () => {
    enableToken();
    const invalidCookie = await middleware(request('/api/ask', { headers: cookieHeader('not-a-session') }));
    expect(invalidCookie.status).toBe(401);
    expect(await invalidCookie.json()).toEqual({ error: 'unauthorized' });

    const validCookie = await sessionValue(TOKEN);
    const invalidQuery = await middleware(request('/api/calendar.ics?token=wrong', { headers: cookieHeader(validCookie) }));
    expect(invalidQuery.status).toBe(401);
    expect(await invalidQuery.json()).toEqual({ error: 'unauthorized' });
  });

  it('exchanges a valid page query token for a clean relative redirect and HttpOnly Lax cookie', async () => {
    enableToken();
    const response = await middleware(request(`/receipts/7?view=full&token=${encodeURIComponent(TOKEN)}`));
    expect(response.status).toBe(303);
    // Next's adapter turns this same-request URL into a relative Location in the live response.
    expect(response.headers.get('location')).toBe('http://vault.local:3000/receipts/7?view=full');
    const setCookie = response.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain(`${SESSION_COOKIE}=`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).toContain('Path=/');
    expect(setCookie).toContain(`Max-Age=${SESSION_MAX_AGE_SECONDS}`);
    expect(setCookie).not.toContain(TOKEN);
    expect(setCookie).not.toMatch(/; Secure(?:;|$)/);
  });

  it('allows a valid query token on APIs and non-GET requests without redirecting, and marks HTTPS cookies Secure', async () => {
    enableToken();
    const api = await middleware(request(`/api/calendar.ics?token=${encodeURIComponent(TOKEN)}`));
    expect(api.status).toBe(200);
    expect(api.headers.get('location')).toBeNull();
    expect(api.headers.get('set-cookie')).toContain(`${SESSION_COOKIE}=`);

    const post = await middleware(
      request(`/api/ingest/upload?token=${encodeURIComponent(TOKEN)}`, {
        method: 'POST',
        headers: { 'x-forwarded-proto': 'https' },
      }),
    );
    expect(post.status).toBe(200);
    expect(post.headers.get('location')).toBeNull();
    expect(post.headers.get('set-cookie')).toMatch(/; Secure(?:;|$)/);

    const https = await middleware(new NextRequest(`https://vault.local/api/ask?token=${encodeURIComponent(TOKEN)}`));
    expect(https.headers.get('set-cookie')).toMatch(/; Secure(?:;|$)/);
  });

  it('fails closed with a 500 when a configured token is too short', async () => {
    vi.stubEnv('PAPERTRAIL_SHARE_TOKEN', 'short');
    const api = await middleware(request('/api/ask'));
    expect(api.status).toBe(500);
    expect(await api.json()).toEqual({ error: 'auth_configuration_error' });

    const page = await middleware(request('/'));
    expect(page.status).toBe(500);
    expect(await page.text()).toContain('configuration');
  });
});
