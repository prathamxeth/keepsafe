// Shared guard: reject any request that carries a vault passphrase in a header.
//
// `/api/ask` and `/api/chat` already inline this check. This module lets every other API
// handler apply the same rule consistently, so a passphrase never enters any handler's
// pipeline — and therefore never appears in request logs — regardless of which endpoint a
// client calls.
//
// The two header names are checked: the canonical `x-vault-passphrase` used by the
// passphraseHeader codec, and the legacy alias `x-passphrase` that some early clients sent.

const json = (body: unknown, status: number): Response =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/**
 * Returns a 400 response when the request contains a passphrase header, otherwise `null`.
 * Call this at the top of every handler that must never receive a passphrase in a header.
 */
export function rejectPassphraseHeader(request: Request): Response | null {
  if (request.headers.has('x-vault-passphrase') || request.headers.has('x-passphrase')) {
    return json({ error: 'secret_transport_forbidden' }, 400);
  }
  return null;
}
