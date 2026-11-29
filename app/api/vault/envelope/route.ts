import { handleGetVaultEnvelope, handlePostVaultEnvelope } from '@/lib/api/vaultEnvelope';

export const runtime = 'nodejs';

/** GET /api/vault/envelope: the stored public key record. Never cached. */
export async function GET(request: Request): Promise<Response> {
  try {
    return await handleGetVaultEnvelope(request);
  } catch {
    return Response.json({ error: 'internal_error' }, { status: 500, headers: { 'Cache-Control': 'no-store' } });
  }
}

/** POST /api/vault/envelope: stores the public key record of a new safe, once. */
export async function POST(request: Request): Promise<Response> {
  try {
    return await handlePostVaultEnvelope(request);
  } catch {
    return Response.json({ error: 'internal_error' }, { status: 500, headers: { 'Cache-Control': 'no-store' } });
  }
}
