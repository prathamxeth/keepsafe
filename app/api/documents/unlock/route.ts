import { handleVaultStatus } from '@/lib/api/documents';

export const runtime = 'nodejs';

/** GET /api/documents/unlock: whether a safe exists yet. Unlocking happens in the browser. */
export async function GET(): Promise<Response> {
  try {
    return await handleVaultStatus();
  } catch {
    return Response.json({ error: 'internal_error' }, { status: 500 });
  }
}
