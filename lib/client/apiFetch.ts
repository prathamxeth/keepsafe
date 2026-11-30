// Client-side fetch wrapper for same-origin API calls. A 401 means the browser session
// expired, so notify the app shell without redirecting immediately and destroying in-progress UI.
export const SESSION_EXPIRED_EVENT = 'papertrail:session-expired';

function isApiRequest(input: RequestInfo | URL): boolean {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  try {
    const url = new URL(raw, window.location.origin);
    return url.origin === window.location.origin && (url.pathname === '/api' || url.pathname.startsWith('/api/'));
  } catch {
    return false;
  }
}

export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const response = await fetch(input, init);
  if (response.status === 401 && isApiRequest(input)) {
    window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT, { detail: { url: String(input) } }));
  }
  return response;
}
