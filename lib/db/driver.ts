// Runtime database bindings. The local path remains better-sqlite3; Cloudflare code uses the
// asynchronous D1 API and never imports the native addon. Keep this module free of Node imports so
// it can be bundled into a Worker.

export type D1Database = globalThis.D1Database;
export type R2Bucket = globalThis.R2Bucket;
export type PapertrailRuntime = 'local' | 'cloudflare';

export function getRuntime(raw = process.env.PAPERTRAIL_RUNTIME): PapertrailRuntime {
  return raw === 'cloudflare' ? 'cloudflare' : 'local';
}

export function isCloudflareRuntime(): boolean {
  return getRuntime() === 'cloudflare';
}

/** Resolve the current Worker bindings. Only called on the Cloudflare branch at request time. */
export async function getCloudflareEnv(): Promise<CloudflareEnv> {
  // `webpackIgnore` prevents the local Next.js build from bundling or resolving this import.
  // At runtime in a Worker, the module is provided by the Cloudflare adapter.
  const { getCloudflareContext } = await import(/* webpackIgnore: true */ '@opennextjs/cloudflare');
  const context = await getCloudflareContext({ async: true });
  if (context.env?.DB === undefined) {
    throw new Error('Cloudflare binding DB is required when PAPERTRAIL_RUNTIME=cloudflare. VAULT_BUCKET (R2) is optional; without it, documents are stored as BLOBs in the vault_blobs D1 table.');
  }
  return context.env;
}

/** Test seam for adapter tests; production uses getCloudflareContext(). */
export async function getCloudflareDatabase(): Promise<D1Database> {
  return (await getCloudflareEnv()).DB;
}
