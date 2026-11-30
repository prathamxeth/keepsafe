// Simple in-memory rate limiter for API endpoints. Uses a token bucket algorithm per IP/key.
// For production Cloudflare deployments, use Cloudflare Rate Limiting binding instead.

interface RateLimitEntry {
  count: number;
  resetTime: number;
}

const store = new Map<string, RateLimitEntry>();

/** Clears expired entries to prevent memory growth. Called automatically every 5 minutes. */
export function cleanRateLimitStore(): void {
  const now = Date.now();
  for (const [key, entry] of store) {
    if (entry.resetTime < now) store.delete(key);
  }
}

// Auto-clean every 5 minutes in non-test environments. The timer is unref'd so it won't
// prevent the process from exiting normally during tests or graceful shutdowns.
if (process.env.NODE_ENV !== 'test') {
  const timer = setInterval(cleanRateLimitStore, 5 * 60 * 1000);
  if (typeof timer === 'object' && 'unref' in timer) timer.unref();
}

/** Rate limit configuration. */
export interface RateLimitConfig {
  /** Max requests per window. */
  max: number;
  /** Window in milliseconds. */
  windowMs: number;
}

/** Default limits for different endpoint types. */
export const RATE_LIMITS: Record<string, RateLimitConfig> = {
  '/api/chat': { max: 30, windowMs: 60_000 }, // 30 requests per minute
  '/api/ask': { max: 30, windowMs: 60_000 }, // 30 questions per minute
  '/api/documents/unlock': { max: 10, windowMs: 60_000 }, // 10 requests per minute
  '/api/documents': { max: 60, windowMs: 60_000 }, // 60 requests per minute (list + upload)
  '/api/ingest/upload': { max: 20, windowMs: 60_000 }, // 20 uploads per minute
  '/api/ingest/email': { max: 10, windowMs: 60_000 }, // 10 emails per minute
  '/api/ingest/share-target': { max: 20, windowMs: 60_000 }, // 20 shares per minute
  '/api/vault/backup': { max: 5, windowMs: 60_000 }, // 5 backups per minute
  '/api/vault/envelope': { max: 20, windowMs: 60_000 }, // 20 envelope reads/writes per minute
};

/**
 * Returns rate-limit key for a request. Uses IP + path.
 *
 * Trust priority:
 * 1. `cf-connecting-ip` — set by Cloudflare, cannot be forged by the client.
 * 2. `x-forwarded-for` — only trusted when NODE_ENV=production, where a trusted reverse proxy
 *    is assumed to prepend the real IP. In local/dev mode any client can forge this header, so
 *    we fall through to 'unknown' to avoid the bypass.
 */
function getRateLimitKey(request: Request, path: string): string {
  const cfIp = request.headers.get('cf-connecting-ip');
  if (cfIp) return `${cfIp}:${path}`;

  // Only trust x-forwarded-for in production (behind a real reverse proxy).
  if (process.env.NODE_ENV === 'production') {
    const xffIp = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
    if (xffIp) return `${xffIp}:${path}`;
  }

  return `unknown:${path}`;
}

/** Check if request is within rate limits. Returns null if allowed, or 429 Response if blocked. */
export function checkRateLimit(request: Request | undefined, path: string): Response | null {
  // If no request provided (e.g., in tests), skip rate limiting
  if (!request) return null;

  // Skip rate limiting in test mode to avoid test interference (each test runs independently)
  if (process.env.NODE_ENV === 'test') return null;

  // Find matching rate limit config. More-specific patterns must appear before less-specific ones
  // in RATE_LIMITS (e.g. /api/documents/unlock before /api/documents) because we stop at first
  // match. Use `=== pattern` for exact paths and `startsWith(pattern + '/')` for subtrees.
  let config: RateLimitConfig | undefined;
  for (const [pattern, cfg] of Object.entries(RATE_LIMITS)) {
    if (path === pattern || path.startsWith(pattern + '/')) {
      config = cfg;
      break;
    }
  }
  if (!config) return null; // No limit configured for this path

  const key = getRateLimitKey(request, path);
  const now = Date.now();

  let entry = store.get(key);
  if (!entry || entry.resetTime < now) {
    // New window
    entry = { count: 1, resetTime: now + config.windowMs };
    store.set(key, entry);
    return null;
  }

  entry.count++;
  if (entry.count > config.max) {
    const retryAfter = Math.ceil((entry.resetTime - now) / 1000);
    return Response.json(
      { error: 'rate_limited', message: 'Too many requests. Please wait a moment and try again.' },
      { status: 429, headers: { 'Retry-After': String(retryAfter), 'Cache-Control': 'no-store' } }
    );
  }

  return null;
}