import { isCloudflareRuntime } from '@/lib/db/driver';
import { checkRateLimit } from '@/lib/security/rateLimit';

export const runtime = 'nodejs';

export async function POST(request: Request): Promise<Response> {
  try {
    // Apply rate limiting
    const rateLimited = checkRateLimit(request, '/api/ingest/upload');
    if (rateLimited) return rateLimited;

    if (isCloudflareRuntime()) {
      const { handleCloudUpload } = await import('@/lib/cloud/api');
      return await handleCloudUpload(request);
    }
    const { handleUpload } = await import('@/lib/api/upload');
    return await handleUpload(request);
  } catch {
    return Response.json({ error: 'internal_error' }, { status: 500 });
  }
}
