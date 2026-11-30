import { handleCreateEncryptedDocument, handleListDocuments } from '@/lib/api/documents';
import { checkRateLimit } from '@/lib/security/rateLimit';

export const runtime = 'nodejs';

/** GET /api/documents: the metadata envelope of every document. No passphrase is needed or accepted. */
export async function GET(request: Request): Promise<Response> {
  try {
    const rateLimited = checkRateLimit(request, '/api/documents');
    if (rateLimited) return rateLimited;

    return await handleListDocuments(request);
  } catch {
    return Response.json({ error: 'internal_error' }, { status: 500 });
  }
}

/** POST /api/documents: stores one browser-encrypted document. Only ciphertext and public metadata arrive. */
export async function POST(request: Request): Promise<Response> {
  try {
    const rateLimited = checkRateLimit(request, '/api/documents');
    if (rateLimited) return rateLimited;

    return await handleCreateEncryptedDocument(request);
  } catch {
    return Response.json({ error: 'internal_error' }, { status: 500 });
  }
}
