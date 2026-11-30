import { isCloudflareRuntime } from '@/lib/db/driver';
import { checkRateLimit } from '@/lib/security/rateLimit';

export const runtime = 'nodejs';

export async function POST(request: Request): Promise<Response> {
  try {
    // Apply rate limiting
    const rateLimited = checkRateLimit(request, '/api/ingest/share-target');
    if (rateLimited) return rateLimited;

    if (isCloudflareRuntime()) {
      const { handleCloudShareTarget } = await import('@/lib/cloud/api');
      return await handleCloudShareTarget(request);
    }
    const { handleShareTarget } = await import('@/lib/api/shareTarget');
    return await handleShareTarget(request);
  } catch {
    return Response.json({ error: 'internal_error' }, { status: 500, headers: { 'Cache-Control': 'no-store' } });
  }
}
