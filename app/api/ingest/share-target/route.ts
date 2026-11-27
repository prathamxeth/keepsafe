import { isCloudflareRuntime } from '@/lib/db/driver';

export const runtime = 'nodejs';

export async function POST(request: Request): Promise<Response> {
  try {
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
