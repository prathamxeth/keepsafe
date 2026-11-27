import { handleDocumentFile, handleEncryptedDocumentFile } from '@/lib/api/documents';

export const runtime = 'nodejs';

export async function GET(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  try { return await handleEncryptedDocumentFile(request, (await context.params).id); }
  catch { return Response.json({ error: 'internal_error' }, { status: 500, headers: { 'Cache-Control': 'no-store' } }); }
}
export async function POST(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  try { return await handleDocumentFile(request, (await context.params).id); }
  catch { return Response.json({ error: 'internal_error' }, { status: 500, headers: { 'Cache-Control': 'no-store' } }); }
}
