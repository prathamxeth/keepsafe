import { handleEncryptedDocumentFile } from '@/lib/api/documents';

export const runtime = 'nodejs';

/** GET /api/documents/[id]/file: the encrypted bytes only. The browser decrypts them with its own key. */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    return await handleEncryptedDocumentFile(request, (await context.params).id);
  } catch {
    return Response.json({ error: 'internal_error' }, { status: 500, headers: { 'Cache-Control': 'no-store' } });
  }
}
