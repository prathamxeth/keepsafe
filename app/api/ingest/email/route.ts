import { isCloudflareRuntime } from '@/lib/db/driver';

export const runtime = 'nodejs';

export async function POST(request: Request): Promise<Response> {
  try {
    if (isCloudflareRuntime()) {
      const { handleCloudEmail } = await import('@/lib/cloud/api');
      return await handleCloudEmail(request);
    }
    const { handleEmail } = await import('@/lib/api/email');
    return await handleEmail(request);
  } catch {
    return Response.json({ error: 'internal_error' }, { status: 500 });
  }
}
