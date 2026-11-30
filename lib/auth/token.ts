// The optional access token, PAPERTRAIL_SHARE_TOKEN: parsing, comparison and the session cookie.
//
// middleware.ts runs in the Next.js Edge runtime, so this module uses only Web APIs
// (TextEncoder, crypto.subtle). It never imports node:crypto or uses Buffer.

/** Environment variable that turns on access control for the whole app. */
export const TOKEN_ENV = 'PAPERTRAIL_SHARE_TOKEN';
/**
 * Explicit opt-out of the fail-closed rule. A production build or a Cloudflare Worker refuses every
 * request while no valid token is set, unless this is exactly `true`. Only set it for a desktop
 * install that listens on 127.0.0.1.
 */
export const ALLOW_UNAUTHENTICATED_ENV = 'PAPERTRAIL_ALLOW_UNAUTHENTICATED';
/** Shortest accepted token. */
export const MIN_TOKEN_LENGTH = 16;
/** Header that Apple Shortcuts, curl and the CLI can send instead of `Authorization: Bearer`. */
export const TOKEN_HEADER = 'x-papertrail-token';
/** Query parameter a browser uses once, on a page GET only. The middleware swaps it for the session cookie. */
export const TOKEN_QUERY_PARAM = 'token';
/** HttpOnly cookie that keeps a browser signed in after it presented the token. */
export const SESSION_COOKIE = 'papertrail_session';
/** 30 days. A browser signs in again with the token after this, or sooner through POST /api/auth/logout. */
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

export type TokenSetting =
  | { mode: 'off' }
  | { mode: 'on'; token: string }
  | { mode: 'invalid'; message: string };

/**
 * Reads the configured token. Unset or blank turns access control off. A value that is set but
 * too short is `invalid`, and the middleware then refuses every request rather than falling open.
 *
 * The token otherwise remains opaque. This preserves existing secrets, including generated values
 * that need URL encoding when used as a `?token=` parameter.
 */
export function parseTokenSetting(raw: string | undefined): TokenSetting {
  const token = raw?.trim() ?? '';
  if (token === '') return { mode: 'off' };
  if (token.length < MIN_TOKEN_LENGTH) {
    return { mode: 'invalid', message: `${TOKEN_ENV} must be at least ${MIN_TOKEN_LENGTH} characters, or unset.` };
  }
  return { mode: 'on', token };
}

const encoder = new TextEncoder();

async function sha256(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
}

/**
 * Compares two strings in a time that depends neither on where they differ nor on their lengths:
 * both are hashed first, so the loop always runs over 32 bytes.
 */
export async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([sha256(a), sha256(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i += 1) diff |= x[i] ^ y[i];
  return diff === 0;
}

/**
 * The session cookie value for a token: hex SHA-256 of a fixed label and the token. The raw
 * token is never stored in the browser, and changing the token signs every browser out.
 */
export async function sessionValue(token: string): Promise<string> {
  const digest = await sha256(`papertrail-session:${token}`);
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** The token in `Authorization: Bearer <token>`, or null for a missing header or another scheme. */
export function bearerToken(authorization: string | null): string | null {
  const match = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(authorization ?? '');
  return match === null ? null : match[1];
}
