// Whole-app request authorization for middleware.ts. This code is Edge-safe: it uses no Node APIs.
import { NextResponse, type NextRequest } from 'next/server';
import {
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  TOKEN_ENV,
  TOKEN_HEADER,
  TOKEN_QUERY_PARAM,
  bearerToken,
  constantTimeEqual,
  parseTokenSetting,
  sessionValue,
} from './token';

/** Assets that must remain reachable before a browser has an authenticated session. */
const PUBLIC_PATHS = new Set([
  // Public discovery document for AI agents (https://llmstxt.org). It describes only the API shape,
  // never vault data, so it is readable without a token, like the manifest.
  '/llms.txt',
  '/manifest.webmanifest',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/icon.svg',
  '/bg-sky.jpg',
  '/favicon.ico',
  '/robots.txt',
]);

export function isPublicPath(pathname: string): boolean {
  return pathname.startsWith('/_next/') || PUBLIC_PATHS.has(pathname);
}

export function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/');
}

type CredentialSource = 'query' | 'authorization' | 'header' | 'cookie';
type Credential = { source: CredentialSource; value: string };

/** Explicit credentials take precedence over the cookie, so an invalid supplied token never falls back to a session. */
function presentedCredential(request: NextRequest): Credential | null {
  if (request.nextUrl.searchParams.has(TOKEN_QUERY_PARAM)) {
    return { source: 'query', value: request.nextUrl.searchParams.get(TOKEN_QUERY_PARAM) ?? '' };
  }

  // Only a Bearer value is a PaperTrail credential. Another scheme (Basic auth added by a reverse
  // proxy, for example) is not ours, so it must not override a valid session cookie.
  const bearer = bearerToken(request.headers.get('authorization'));
  if (bearer !== null) return { source: 'authorization', value: bearer };

  const header = request.headers.get(TOKEN_HEADER);
  if (header !== null) return { source: 'header', value: header };

  const cookie = request.cookies.get(SESSION_COOKIE)?.value;
  return cookie === undefined ? null : { source: 'cookie', value: cookie };
}

function isHttps(request: NextRequest): boolean {
  if (request.nextUrl.protocol === 'https:') return true;
  // A TLS-terminating proxy normally sends the original scheme first. A forged value can only
  // make the cookie stricter over HTTP; it cannot authenticate a request.
  return request.headers.get('x-forwarded-proto')?.split(',', 1)[0].trim().toLowerCase() === 'https';
}

function setSessionCookie(response: NextResponse, value: string, request: NextRequest): NextResponse {
  response.cookies.set({
    name: SESSION_COOKIE,
    value,
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_MAX_AGE_SECONDS,
    secure: isHttps(request),
  });
  return response;
}

function cleanRedirectLocation(request: NextRequest): string {
  const url = request.nextUrl.clone();
  url.searchParams.delete(TOKEN_QUERY_PARAM);
  // Next's middleware adapter only accepts an absolute Location. It recognizes this request URL
  // as same-origin and serializes it as a relative redirect before it reaches the browser.
  return url.toString();
}

function htmlEscape(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
}

function unauthorizedResponse(request: NextRequest): NextResponse {
  const headers = { 'Cache-Control': 'no-store', 'WWW-Authenticate': 'Bearer realm="PaperTrail"' };
  if (isApiPath(request.nextUrl.pathname)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401, headers });
  }

  const action = htmlEscape(request.nextUrl.pathname);
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>PaperTrail access required</title><style>${SIGN_IN_CSS}</style></head><body><main><h1>PaperTrail</h1><p>This vault needs an access token.</p><form method="get" action="${action}"><label for="token">Access token</label><input id="token" name="token" type="password" autocomplete="current-password" autofocus required><button type="submit">Open vault</button></form></main></body></html>`;
  return new NextResponse(body, { status: 401, headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } });
}

/**
 * Styles for the sign-in page. It is served before any app CSS can load, so the sky ramp, window
 * greys and blues are repeated here from the `--pt-*` tokens in app/globals.css. The sky photo is
 * left out on purpose: middleware cannot tell whether it exists, and a missing file would 404.
 */
const SIGN_IN_CSS =
  'html{background:#5A8CC6}' +
  'body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;box-sizing:border-box;' +
  'background:linear-gradient(180deg,#265796 0,#3A70B0 30%,#5A8CC6 62%,#86AEDB 86%,#B4CDEA 100%) fixed;' +
  "font:14px/1.4 'Helvetica Neue',Helvetica,Arial,system-ui,sans-serif;color:#0F1E33}" +
  'main{width:min(100%,22rem);padding:24px;border:1px solid #A7A7A7;border-radius:8px 8px 0 0;' +
  'background:rgba(255,255,255,.88);box-shadow:0 12px 24px -4px rgba(8,26,54,.45),0 32px 64px -8px rgba(8,26,54,.4)}' +
  'h1{margin:0 0 4px;font-size:20px}p{margin:0 0 16px;color:#334A66}' +
  'label{display:block;margin-bottom:6px;font-weight:700}' +
  'input{box-sizing:border-box;width:100%;height:34px;padding:0 10px;border:1px solid #A9A9A9;border-radius:3px;' +
  'background:#fff;font:inherit;color:#222}' +
  'input:focus{outline:2px solid rgba(90,148,224,.6);border-color:#5A94E0}' +
  'button{margin-top:12px;width:100%;height:36px;border:0;border-radius:10px;background:#3B74B4;color:#fff;font:inherit;font-weight:700;cursor:pointer}' +
  'button:hover{background:#255387}';

function invalidConfigurationResponse(request: NextRequest): NextResponse {
  const headers = { 'Cache-Control': 'no-store' };
  if (isApiPath(request.nextUrl.pathname)) {
    return NextResponse.json({ error: 'auth_configuration_error' }, { status: 500, headers });
  }
  return new NextResponse('<!doctype html><title>PaperTrail configuration error</title><p>PaperTrail access-token configuration is invalid.</p>', {
    status: 500,
    headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' },
  });
}

/**
 * Applies optional token access control. If no token is configured, all requests continue as
 * before. If a query token authenticates a page GET or HEAD, redirect without it so the token is
 * not left in the address bar; APIs and non-GET requests continue directly for integrations.
 */
export async function authorizeRequest(request: NextRequest): Promise<NextResponse> {
  const pathname = request.nextUrl.pathname;
  if (isPublicPath(pathname)) return NextResponse.next();

  const setting = parseTokenSetting(process.env[TOKEN_ENV]);
  if (setting.mode === 'off') return NextResponse.next();
  if (setting.mode === 'invalid') return invalidConfigurationResponse(request);

  const credential = presentedCredential(request);
  if (credential === null) return unauthorizedResponse(request);

  const expected = credential.source === 'cookie' ? await sessionValue(setting.token) : setting.token;
  if (!(await constantTimeEqual(credential.value, expected))) return unauthorizedResponse(request);

  if (credential.source !== 'query') return NextResponse.next();

  const cookie = await sessionValue(setting.token);
  if (!isApiPath(pathname) && (request.method === 'GET' || request.method === 'HEAD')) {
    // Use the constructor rather than NextResponse.redirect(nextUrl), so this stays a 303. The
    // adapter serializes this same-request absolute URL as a relative Location for the browser.
    return setSessionCookie(new NextResponse(null, { status: 303, headers: { Location: cleanRedirectLocation(request), 'Cache-Control': 'no-store' } }), cookie, request);
  }
  return setSessionCookie(NextResponse.next(), cookie, request);
}
