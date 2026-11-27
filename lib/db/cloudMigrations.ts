// Cloudflare migrations are intentionally applied by Wrangler, not from a Worker request.
// These files mirror the local `lib/db/migrations/` schema (0001, 0002; local 0003 is D1 0004) and add D1-specific
// storage (0003). Apply them with:
//   npx wrangler d1 migrations apply papertrail --remote
// before the first deploy and on every future schema migration.
export const CLOUDFLARE_MIGRATIONS_DIR = 'migrations/d1';
export const CLOUDFLARE_MIGRATIONS = ['0001_init.sql', '0002_recurring.sql', '0003_vault_blobs.sql', '0004_personal_docs.sql', '0005_personal_document_vault.sql'] as const;
