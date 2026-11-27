import { createHash } from 'node:crypto';

/**
 * Lowercase hex SHA-256 (64 characters) of the exact bytes given.
 * For an email body with no attachment, pass the UTF-8 body bytes.
 */
export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}
