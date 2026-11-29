import { handleChat } from '@/lib/api/chat';

export const runtime = 'nodejs';

export async function POST(request: Request): Promise<Response> {
  try {
    return await handleChat(request);
  } catch {
    return Response.json({ error: 'internal_error' }, { status: 500 });
  }
}
