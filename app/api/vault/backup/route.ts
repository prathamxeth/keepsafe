import { handleExportVaultBackup, handleImportVaultBackup } from '@/lib/api/vaultBackup';

export const runtime = 'nodejs';

/** GET /api/vault/backup: the safe as one .keepsafe.json file. Needs the Vault Password header. */
export async function GET(request: Request): Promise<Response> {
  try {
    return await handleExportVaultBackup(request);
  } catch {
    return Response.json({ error: 'backup_failed' }, { status: 500, headers: { 'Cache-Control': 'no-store' } });
  }
}

/** POST /api/vault/backup: adds what the safe is missing from a backup file. Needs the Vault Password header. */
export async function POST(request: Request): Promise<Response> {
  try {
    return await handleImportVaultBackup(request);
  } catch {
    return Response.json({ error: 'restore_failed' }, { status: 500, headers: { 'Cache-Control': 'no-store' } });
  }
}
