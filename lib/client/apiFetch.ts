// Client-side fetch wrapper for same-origin API calls. A 401 means the browser session
// expired, so notify the app shell without redirecting immediately and destroying in-progress UI.
// Other errors (413, 415, 429, network failures) are returned as rejected promises with clear messages.
export const SESSION_EXPIRED_EVENT = 'papertrail:session-expired';

/** User-friendly error messages for common API failures. */
export interface ApiError extends Error {
  status: number;
  code: 'session_expired' | 'payload_too_large' | 'unsupported_type' | 'rate_limited' | 'network_error' | 'server_error' | 'unknown';
  retryable: boolean;
}

function isApiRequest(input: RequestInfo | URL): boolean {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  try {
    const url = new URL(raw, window.location.origin);
    return url.origin === window.location.origin && (url.pathname === '/api' || url.pathname.startsWith('/api/'));
  } catch {
    return false;
  }
}

function createApiError(status: number, message: string): ApiError {
  const error = new Error(message) as ApiError;
  error.status = status;
  error.code = 'unknown';
  error.retryable = false;

  switch (status) {
    case 401:
      error.code = 'session_expired';
      error.message = 'Your session has expired. Please sign in again.';
      error.retryable = false;
      break;
    case 413:
      error.code = 'payload_too_large';
      error.message = 'The file is too large. Try a smaller file.';
      error.retryable = false;
      break;
    case 415:
      error.code = 'unsupported_type';
      error.message = 'This file type is not supported. Use PDF, PNG, or JPEG.';
      error.retryable = false;
      break;
    case 429:
      error.code = 'rate_limited';
      error.message = 'Too many requests. Please wait a moment and try again.';
      error.retryable = true;
      break;
    case 500:
    case 502:
    case 503:
      error.code = 'server_error';
      error.message = 'The server is temporarily unavailable. Please try again.';
      error.retryable = true;
      break;
    default:
      error.message = message || `Request failed with status ${status}`;
      error.retryable = status >= 500;
  }
  return error;
}

export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(input, init);
  } catch (networkError) {
    // Network failure (offline, DNS, etc.)
    const error = createApiError(0, 'Could not reach the server. Check your internet connection.');
    error.code = 'network_error';
    throw error;
  }

  if (response.status === 401 && isApiRequest(input)) {
    window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT, { detail: { url: String(input) } }));
  }

  // For client errors (4xx except 401), throw a structured error with user-friendly message
  if (response.status >= 400 && response.status < 500 && response.status !== 401) {
    let detail = '';
    try {
      const body = await response.json();
      detail = (body as { error?: string })?.error ?? '';
    } catch {
      // Ignore JSON parse errors
    }
    const errorMessage = detail || response.statusText;
    throw createApiError(response.status, errorMessage);
  }

  // For server errors (5xx), throw retryable error
  if (response.status >= 500) {
    throw createApiError(response.status, 'Server error');
  }

  return response;
}