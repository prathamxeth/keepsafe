import { handleVaultStatus } from '@/lib/api/documents';
import { checkRateLimit } from '@/lib/security/rateLimit';

export const runtime = 'nodejs';

/** GET /api/documents/unlock: whether a safe exists yet. Unlocking happens in the browser. */
export async function GET(request: Request): Promise<Response> {
  try {
    // Apply rate limiting
    const rateLimited = checkRateLimit(request, '/api/documents/unlock');
    if (rateLimited) return rateLimited;

    return await handleVaultStatus();
  } catch {
    return Response.json({ error: 'internal_error' }, { status: 500 });
  }
}
