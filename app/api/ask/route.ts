import { handleAsk } from '@/lib/api/ask';

export const runtime = 'nodejs';

export async function POST(request: Request): Promise<Response> {
  try {
    return await handleAsk(request);
  } catch {
    return Response.json({ error: 'internal_error' }, { status: 500 });
  }
}
