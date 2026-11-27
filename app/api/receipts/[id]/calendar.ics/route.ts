import { isCloudflareRuntime } from '@/lib/db/driver';

export const runtime = 'nodejs';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const { id } = await params;
    if (isCloudflareRuntime()) {
      const { handleCloudReceiptCalendar } = await import('@/lib/cloud/calendar');
      return await handleCloudReceiptCalendar(request, id);
    }
    const { handleReceiptCalendar } = await import('@/lib/api/calendar');
    return handleReceiptCalendar(request, id);
  } catch {
    return Response.json({ error: 'internal_error' }, { status: 500 });
  }
}
