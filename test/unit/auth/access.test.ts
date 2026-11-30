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
    expect(api.headers.get('www-authenticate')).toBe('Bearer realm="KeepSafe"');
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

  it('rejects invalid cookies and invalid query tokens', async () => {
    enableToken();
    const invalidCookie = await middleware(request('/api/ask', { headers: cookieHeader('not-a-session') }));
    expect(invalidCookie.status).toBe(401);
    expect(await invalidCookie.json()).toEqual({ error: 'unauthorized' });

    const validCookie = await sessionValue(TOKEN);
    const wrongPageToken = await middleware(request('/receipts/7?token=wrong', { headers: cookieHeader(validCookie) }));
    expect(wrongPageToken.status).toBe(401);
    expect(wrongPageToken.headers.get('set-cookie')).toBeNull();
  });

  it('exchanges a valid page query token for a 302 to the clean URL and a 30-day HttpOnly Lax cookie', async () => {
    enableToken();
    const response = await middleware(request(`/receipts/7?view=full&token=${encodeURIComponent(TOKEN)}`));
    expect(response.status).toBe(302);
    // Next's adapter turns this same-request URL into a relative Location in the live response.
    expect(response.headers.get('location')).toBe('http://vault.local:3000/receipts/7?view=full');
    expect(response.headers.get('location')).not.toContain('token');
    const setCookie = response.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain(`${SESSION_COOKIE}=`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).toContain('Path=/');
    expect(SESSION_MAX_AGE_SECONDS).toBe(2_592_000);
    expect(setCookie).toContain('Max-Age=2592000');
    expect(setCookie).not.toContain(TOKEN);
    expect(setCookie).not.toMatch(/; Secure(?:;|$)/);

    const head = await middleware(request(`/?token=${encodeURIComponent(TOKEN)}`, { method: 'HEAD' }));
    expect(head.status).toBe(302);
  });

  it('refuses ?token= on every API route, even a valid one, and never sets a cookie from it', async () => {
    enableToken();
    for (const path of ['/api/calendar.ics', '/api/ask', '/api/documents', '/api/auth/logout']) {
      const response = await middleware(request(`${path}?token=${encodeURIComponent(TOKEN)}`));
      expect(response.status, path).toBe(401);
      expect(response.headers.get('set-cookie'), path).toBeNull();
      expect(response.headers.get('location'), path).toBeNull();
      const body = (await response.json()) as { error: string; message: string };
      expect(body.error).toBe('unauthorized');
      expect(body.message).toContain('not in the URL');
    }
    const post = await middleware(request(`/api/ingest/upload?token=${encodeURIComponent(TOKEN)}`, { method: 'POST' }));
    expect(post.status).toBe(401);

    // A valid header does not excuse a secret in the URL: the client must stop sending it there.
    const both = await middleware(request(`/api/ask?token=${encodeURIComponent(TOKEN)}`, { headers: { authorization: `Bearer ${TOKEN}` } }));
    expect(both.status).toBe(401);
    const cookieAndQuery = await middleware(request(`/api/ask?token=${encodeURIComponent(TOKEN)}`, { headers: cookieHeader(await sessionValue(TOKEN)) }));
    expect(cookieAndQuery.status).toBe(401);
  });

  it('accepts ?token= only on a page GET or HEAD, not on a page POST', async () => {
    enableToken();
    const post = await middleware(request(`/receipts/7?token=${encodeURIComponent(TOKEN)}`, { method: 'POST' }));
    expect(post.status).toBe(401);
    expect(post.headers.get('set-cookie')).toBeNull();
  });

  it('marks the cookie Secure over HTTPS, directly or behind a proxy', async () => {
    enableToken();
    const proxied = await middleware(request(`/?token=${encodeURIComponent(TOKEN)}`, { headers: { 'x-forwarded-proto': 'https' } }));
    expect(proxied.status).toBe(302);
    expect(proxied.headers.get('set-cookie')).toMatch(/; Secure(?:;|$)/);

    const https = await middleware(new NextRequest(`https://vault.local/?token=${encodeURIComponent(TOKEN)}`));
    expect(https.headers.get('set-cookie')).toMatch(/; Secure(?:;|$)/);
  });

  it('refuses a configured token that is too short with a 500 outside production', async () => {
    vi.stubEnv('PAPERTRAIL_SHARE_TOKEN', 'short');
    const api = await middleware(request('/api/ask'));
    expect(api.status).toBe(500);
    expect(await api.json()).toEqual({ error: 'auth_configuration_error' });

    const page = await middleware(request('/'));
    expect(page.status).toBe(500);
    expect(await page.text()).toContain('configuration');
  });
});

describe('fail-closed authentication in production and on Cloudflare', () => {
  const guards: Array<[string, () => void]> = [
    ['NODE_ENV=production', () => vi.stubEnv('NODE_ENV', 'production')],
    ['PAPERTRAIL_RUNTIME=cloudflare', () => vi.stubEnv('PAPERTRAIL_RUNTIME', 'cloudflare')],
  ];

  for (const [name, guard] of guards) {
    it(`answers 503 to every request with no token when ${name}`, async () => {
      guard();
      const api = await middleware(request('/api/documents'));
      expect(api.status).toBe(503);
      expect(api.headers.get('cache-control')).toBe('no-store');
      expect(await api.json()).toEqual({ error: 'auth_not_configured' });

      const page = await middleware(request('/'));
      expect(page.status).toBe(503);
      expect(await page.text()).toContain('no access token');

      // Even a request that carries a credential gets nothing: there is no token to check it against.
      const withCredential = await middleware(request('/api/ask', { headers: { authorization: `Bearer ${TOKEN}` } }));
      expect(withCredential.status).toBe(503);
    });

    it(`answers 503 to a token shorter than ${MIN_TOKEN_LENGTH} characters when ${name}, even with the opt-out`, async () => {
      guard();
      vi.stubEnv('PAPERTRAIL_SHARE_TOKEN', 'x'.repeat(MIN_TOKEN_LENGTH - 1));
      expect((await middleware(request('/api/ask'))).status).toBe(503);
      vi.stubEnv('PAPERTRAIL_ALLOW_UNAUTHENTICATED', 'true');
      const response = await middleware(request('/api/ask'));
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: 'auth_configuration_error' });
    });

    it(`still authenticates normally with a valid token when ${name}`, async () => {
      guard();
      enableToken();
      expect((await middleware(request('/api/ask'))).status).toBe(401);
      expect((await middleware(request('/api/ask', { headers: { authorization: `Bearer ${TOKEN}` } }))).status).toBe(200);
    });

    it(`lets requests through with no token only for the exact opt-out PAPERTRAIL_ALLOW_UNAUTHENTICATED=true when ${name}`, async () => {
      guard();
      vi.stubEnv('PAPERTRAIL_ALLOW_UNAUTHENTICATED', 'true');
      expect((await middleware(request('/api/documents'))).status).toBe(200);
      expect((await middleware(request('/'))).status).toBe(200);

      for (const almost of ['1', 'TRUE', 'yes', ' true', 'false', '']) {
        vi.stubEnv('PAPERTRAIL_ALLOW_UNAUTHENTICATED', almost);
        expect((await middleware(request('/api/documents'))).status, JSON.stringify(almost)).toBe(503);
      }
    });
  }

  it('keeps the public discovery and PWA assets reachable while it refuses everything else', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect((await middleware(request('/manifest.webmanifest'))).status).toBe(200);
    expect((await middleware(request('/llms.txt'))).status).toBe(200);
    expect((await middleware(request('/api/vault/version'))).status).toBe(503);
  });

  it('does not guard `next dev` or the test runner, so local development stays open', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    expect((await middleware(request('/api/documents'))).status).toBe(200);
    vi.stubEnv('NODE_ENV', 'test');
    expect((await middleware(request('/api/documents'))).status).toBe(200);
  });
});

describe('POST /api/auth/logout', () => {
  it('clears the session cookie with Max-Age=0 and the attributes it was set with', async () => {
    const { POST } = await import('@/app/api/auth/logout/route');
    const response = await POST(new Request('http://vault.local:3000/api/auth/logout', { method: 'POST' }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'signed_out' });
    expect(response.headers.get('cache-control')).toBe('no-store');
    const setCookie = response.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain(`${SESSION_COOKIE}=;`);
    expect(setCookie).toContain('Max-Age=0');
    expect(setCookie).toContain('Path=/');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).not.toMatch(/; Secure(?:;|$)/);
  });

  it('marks the clearing cookie Secure over HTTPS so the browser replaces the Secure original', async () => {
    const { POST } = await import('@/app/api/auth/logout/route');
    const proxied = await POST(new Request('http://vault.local:3000/api/auth/logout', { method: 'POST', headers: { 'x-forwarded-proto': 'https' } }));
    expect(proxied.headers.get('set-cookie')).toMatch(/; Secure(?:;|$)/);
    const direct = await POST(new Request('https://vault.local/api/auth/logout', { method: 'POST' }));
    expect(direct.headers.get('set-cookie')).toMatch(/; Secure(?:;|$)/);
  });

  it('refuses a cross-site request, so another site cannot sign a user out', async () => {
    const { POST } = await import('@/app/api/auth/logout/route');
    const response = await POST(new Request('http://vault.local:3000/api/auth/logout', { method: 'POST', headers: { origin: 'https://evil.example' } }));
    expect(response.status).toBe(403);
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('is behind the access token: an unauthenticated request never reaches it', async () => {
    enableToken();
    const response = await middleware(request('/api/auth/logout', { method: 'POST' }));
    expect(response.status).toBe(401);
    const signedIn = await middleware(request('/api/auth/logout', { method: 'POST', headers: cookieHeader(await sessionValue(TOKEN)) }));
    expect(signedIn.status).toBe(200);
  });
});
