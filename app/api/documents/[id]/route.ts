import { handleRevealDocument } from '@/lib/api/documents';

export const runtime = 'nodejs';

export async function POST(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    return await handleRevealDocument(request, (await context.params).id);
  } catch {
    return Response.json({ error: 'internal_error' }, { status: 500 });
  }
}
