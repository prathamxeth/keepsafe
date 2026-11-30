import { handleChat } from '@/lib/api/chat';
import { checkRateLimit } from '@/lib/security/rateLimit';

export const runtime = 'nodejs';

export async function POST(request: Request): Promise<Response> {
  try {
    // Apply rate limiting
    const rateLimited = checkRateLimit(request, '/api/chat');
    if (rateLimited) return rateLimited;

    return await handleChat(request);
  } catch {
    return Response.json({ error: 'internal_error' }, { status: 500 });
  }
}
