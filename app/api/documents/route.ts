import { handleCreateDocument, handleListDocuments } from '@/lib/api/documents';

export const runtime = 'nodejs';

export async function GET(request: Request): Promise<Response> {
  try {
    return await handleListDocuments(request);
  } catch {
    return Response.json({ error: 'internal_error' }, { status: 500 });
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    return await handleCreateDocument(request);
  } catch {
    return Response.json({ error: 'internal_error' }, { status: 500 });
  }
}
