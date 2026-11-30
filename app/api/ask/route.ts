import { handleAsk } from '@/lib/api/ask';
import { checkRateLimit } from '@/lib/security/rateLimit';

export const runtime = 'nodejs';

export async function POST(request: Request): Promise<Response> {
  try {
    // Apply rate limiting
    const rateLimited = checkRateLimit(request, '/api/ask');
    if (rateLimited) return rateLimited;

    return await handleAsk(request);
  } catch {
    return Response.json({ error: 'internal_error' }, { status: 500 });
  }
}
