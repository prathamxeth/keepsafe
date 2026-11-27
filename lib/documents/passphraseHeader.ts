// The `X-Vault-Passphrase` header: base64 of the passphrase's UTF-8 bytes, so any character
// survives an HTTP header. Pure and import-free, so the browser and the server share one codec.

export const PASSPHRASE_HEADER = 'x-vault-passphrase';

export function encodePassphraseHeader(passphrase: string): string {
  const bytes = new TextEncoder().encode(passphrase);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/** The passphrase in a request's header, or null when it is absent or not valid base64 UTF-8. */
export function readPassphraseHeader(headers: Headers): string | null {
  const raw = headers.get(PASSPHRASE_HEADER);
  if (raw === null || raw === '' || raw.length > 1024) return null;
  try {
    const binary = atob(raw);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}
