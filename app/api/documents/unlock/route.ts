import { handleUnlock, handleVaultStatus } from '@/lib/api/documents';

export const runtime = 'nodejs';

export async function GET(): Promise<Response> {
  try {
    return await handleVaultStatus();
  } catch {
    return Response.json({ error: 'internal_error' }, { status: 500 });
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    return await handleUnlock(request);
  } catch {
    return Response.json({ error: 'internal_error' }, { status: 500 });
  }
}
