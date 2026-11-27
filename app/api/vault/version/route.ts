import { isCloudflareRuntime } from '@/lib/db/driver';

export const runtime = 'nodejs';

export async function GET(): Promise<Response> {
  try {
    if (isCloudflareRuntime()) {
      const { ensureCloudDatabase } = await import('@/lib/cloud/bootstrap');
      const { cloudVaultVersion } = await import('@/lib/db/cloudQueries');
      return Response.json({ version: await cloudVaultVersion(await ensureCloudDatabase()) }, { headers: { 'Cache-Control': 'no-store' } });
    }
    const { handleVaultVersion } = await import('@/lib/api/vault');
    return handleVaultVersion();
  } catch {
    return Response.json({ error: 'internal_error' }, { status: 500, headers: { 'Cache-Control': 'no-store' } });
  }
}
