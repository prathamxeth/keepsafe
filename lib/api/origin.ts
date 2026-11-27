// Browser-origin guard shared by the mutating ingest endpoints.
//
// A missing Origin remains valid for curl, Apple Shortcuts and server-to-server integrations. A
// browser cannot forge Origin or Sec-Fetch-Site, so cross-site browser POSTs are rejected before
// their bodies are parsed or any database work begins.

function forbidden(): Response {
  return Response.json(
    { error: 'cross_origin_forbidden' },
    { status: 403, headers: { 'Cache-Control': 'no-store' } },
  );
}

/** Normalizes a Host header the same way URL.host normalizes an Origin's host and default port. */
function normalizedHost(value: string): string | null {
  const host = value.trim();
  if (host === '' || /[/?#@]/.test(host)) return null;
  try {
    return new URL(`http://${host}`).host.toLowerCase();
  } catch {
    return null;
  }
}

function targetHost(request: Request): string | null {
  const fromHeader = request.headers.get('host');
  if (fromHeader !== null) return normalizedHost(fromHeader);
  try {
    return new URL(request.url).host.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Returns a 403 response if this is a browser request from another origin, otherwise `null`.
 * `Host` is used in preference to request.url because Next can construct request.url with its
 * own localhost base even when a browser reached the server through a LAN hostname.
 */
export function rejectCrossOrigin(request: Request): Response | null {
  const fetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (fetchSite === 'same-origin' || fetchSite === 'none') return null;
  if (fetchSite === 'cross-site' || fetchSite === 'same-site') return forbidden();

  const origin = request.headers.get('origin');
  if (origin === null) return null;
  if (origin === 'null') return forbidden();

  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    return forbidden();
  }
  if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') return forbidden();

  const host = targetHost(request);
  return host !== null && originUrl.host.toLowerCase() === host ? null : forbidden();
}
