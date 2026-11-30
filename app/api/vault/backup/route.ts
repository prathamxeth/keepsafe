import { handleExportVaultBackup, handleImportVaultBackup } from '@/lib/api/vaultBackup';
import { checkRateLimit } from '@/lib/security/rateLimit';

export const runtime = 'nodejs';

/** GET /api/vault/backup: the safe as one .keepsafe.json file. No password is sent. */
export async function GET(request: Request): Promise<Response> {
  try {
    // Apply rate limiting
    const rateLimited = checkRateLimit(request, '/api/vault/backup');
    if (rateLimited) return rateLimited;

    return await handleExportVaultBackup(request);
  } catch {
    return Response.json({ error: 'backup_failed' }, { status: 500, headers: { 'Cache-Control': 'no-store' } });
  }
}

/** POST /api/vault/backup: adds what the safe is missing from a backup file. No password is sent. */
export async function POST(request: Request): Promise<Response> {
  try {
    // Apply rate limiting
    const rateLimited = checkRateLimit(request, '/api/vault/backup');
    if (rateLimited) return rateLimited;

    return await handleImportVaultBackup(request);
  } catch {
    return Response.json({ error: 'restore_failed' }, { status: 500, headers: { 'Cache-Control': 'no-store' } });
  }
}
