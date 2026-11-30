// Logic of GET and POST /api/vault/envelope. It lives here because a Next.js route file may only export HTTP
// method handlers. `store` is injectable for tests.
//
// The record is public key material: a salt, the wrapped document key and its IV, and the canary. A Vault Password
// never reaches these handlers, and nothing here logs a request body.
import { readStoredEnvelope, saveStoredEnvelope } from '@/lib/documents/envelope';
import { openDocumentStore, type SqlStore } from '@/lib/documents/store';
import { vaultEnvelopeRecordSchema } from '@/lib/security/vaultEnvelope';
import { rejectCrossOrigin } from './origin';
import { rejectPassphraseHeader } from './passphraseGuard';

export interface VaultEnvelopeDeps {
  store?: SqlStore;
}

const MAX_RECORD_BYTES = 4096;
const json = (body: unknown, status: number): Response => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const storeOf = (deps: VaultEnvelopeDeps): Promise<SqlStore> => (deps.store ? Promise.resolve(deps.store) : openDocumentStore());

/** GET /api/vault/envelope: the stored key record, or {envelope: null} before the safe is set up. */
export async function handleGetVaultEnvelope(request: Request, deps: VaultEnvelopeDeps = {}): Promise<Response> {
  const cross = rejectCrossOrigin(request);
  if (cross !== null) return cross;
  const forbidden = rejectPassphraseHeader(request);
  if (forbidden !== null) return forbidden;
  return json({ envelope: await readStoredEnvelope(await storeOf(deps)) }, 200);
}

/**
 * POST /api/vault/envelope: stores the key record once. Posting the same record again is harmless, and a different
 * record is refused, because documents are sealed under the stored key.
 */
export async function handlePostVaultEnvelope(request: Request, deps: VaultEnvelopeDeps = {}): Promise<Response> {
  const cross = rejectCrossOrigin(request);
  if (cross !== null) return cross;
  const forbidden = rejectPassphraseHeader(request);
  if (forbidden !== null) return forbidden;
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_RECORD_BYTES) return json({ error: 'envelope_too_large' }, 413);
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return json({ error: 'invalid_request' }, 400);
  }
  const parsed = vaultEnvelopeRecordSchema.safeParse(raw);
  if (!parsed.success) return json({ error: 'invalid_envelope', message: 'The safe record is not valid.' }, 400);
  const outcome = await saveStoredEnvelope(await storeOf(deps), parsed.data);
  if (outcome === 'created') return json({ status: 'created' }, 201);
  if (outcome === 'unchanged') return json({ status: 'unchanged' }, 200);
  return json({ error: 'already_set_up', message: 'This device already has a safe. Unlock it instead.' }, 409);
}
