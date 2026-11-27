import { isCloudflareRuntime } from '@/lib/db/driver';

export const runtime = 'nodejs';

export async function GET(request: Request): Promise<Response> {
  try {
    if (isCloudflareRuntime()) {
      const { handleCloudBulkCalendar } = await import('@/lib/cloud/calendar');
      return await handleCloudBulkCalendar(request);
    }
    const { handleScopedCalendar } = await import('@/lib/api/calendar');
    return await handleScopedCalendar(request);
  } catch {
    return Response.json({ error: 'internal_error' }, { status: 500 });
  }
}
