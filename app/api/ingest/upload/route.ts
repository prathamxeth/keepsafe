import { isCloudflareRuntime } from '@/lib/db/driver';

export const runtime = 'nodejs';

export async function POST(request: Request): Promise<Response> {
  try {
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
