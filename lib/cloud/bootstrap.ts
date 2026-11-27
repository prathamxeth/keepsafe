// Cloudflare D1 bootstrap and demo seeding. Runs lazily on the first request, because Workers have
// no process start hook. A D1 migration table makes it idempotent across concurrent isolates.
import { SEED_DOCUMENTS } from '@/lib/db/seedDocuments';
import { sha256 } from '@/lib/ingest/hash';
import { detectType } from '@/lib/extraction/detectType';
import { storeOriginal } from '@/lib/ingest/storage';
import { getCloudflareEnv, type D1Database } from '@/lib/db/driver';
import { extractCloud } from './extract';
import { cloudPersistReceipt } from './persist';

const globalForCloud = globalThis as typeof globalThis & { __papertrailCloudReady?: Promise<void> };

async function seedCloud(env: CloudflareEnv): Promise<void> {
  if ((env.PAPERTRAIL_DEMO_MODE ?? process.env.PAPERTRAIL_DEMO_MODE ?? '').toLowerCase() !== 'true') return;
  const has = await env.DB.prepare('SELECT 1 AS ok FROM receipts LIMIT 1').first<{ ok: number }>();
  if (has !== null) return;
  for (const doc of SEED_DOCUMENTS) {
    const bytes = new TextEncoder().encode(doc.text);
    const sha = sha256(bytes);
    if (await env.DB.prepare('SELECT id FROM receipts WHERE file_sha256 = ?').bind(sha).first<{ id: number }>()) continue;
    const type = detectType(bytes);
    if (type !== 'text') throw new Error(`demo seed ${doc.name} is not text`);
    const extracted = await extractCloud(bytes, type);
    if (extracted.status !== 'ok') throw new Error(`demo seed ${doc.name} failed: ${extracted.status}`);
    const stored = await storeOriginal(bytes, sha, { ext: 'txt', mime: 'text/plain' }, { env });
    await cloudPersistReceipt(env.DB, extracted.validated, {
      sha256: sha,
      originalFilename: `${doc.name}.txt`,
      storedPath: stored.path,
      mimeType: 'text/plain',
      source: 'seed',
      sourceMeta: { seed: doc.name, extraction: { template: extracted.template, tiers: ['deterministic'], notes: [] } },
    });
  }
}

export async function ensureCloudReady(env?: CloudflareEnv): Promise<CloudflareEnv> {
  if (!globalForCloud.__papertrailCloudReady) {
    const current = env ?? (await getCloudflareEnv());
    globalForCloud.__papertrailCloudReady = (async () => {
      // Wrangler applies migrations/d1 before deployment. A Worker request must never race a schema
      // migration: D1's deployment migration log is the one source of migration truth.
      await seedCloud(current);
    })();
  }
  await globalForCloud.__papertrailCloudReady;
  return env ?? (await getCloudflareEnv());
}

export async function ensureCloudDatabase(env?: CloudflareEnv): Promise<D1Database> {
  return (await ensureCloudReady(env)).DB;
}
