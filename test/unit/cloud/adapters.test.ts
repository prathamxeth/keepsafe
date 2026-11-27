import { deflateSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { extractPdfTextPure } from '@/lib/cloud/extract';
import { ensureCloudReady } from '@/lib/cloud/bootstrap';
import { cloudFindReceiptIdByHash, cloudRetrieveReceipts } from '@/lib/db/cloudQueries';
import { CLOUDFLARE_MIGRATIONS, CLOUDFLARE_MIGRATIONS_DIR } from '@/lib/db/cloudMigrations';
import { originalKey, readOriginal, removeOriginal, storeOriginal } from '@/lib/ingest/storage';
import { buildPdf } from '../../helpers/pdf';

const DB = (impl: (sql: string, params: unknown[]) => { first?: unknown; all?: unknown[]; run?: unknown }) => ({
  prepare(sql: string) {
    const bound: unknown[] = [];
    const statement = {
      bind(...values: unknown[]) { bound.splice(0, bound.length, ...values); return statement; },
      async first() { return impl(sql, bound).first ?? null; },
      async all() { return { results: impl(sql, bound).all ?? [], success: true }; },
      async run() { return { success: true, meta: impl(sql, bound).run ?? {} }; },
    };
    return statement;
  },
  async batch(statements: unknown[]) { return statements.map(() => ({ success: true })); },
  async exec() { return { count: 1, duration: 0 }; },
});

function bucket() {
  const values = new Map<string, { bytes: Uint8Array; contentType?: string }>();
  return {
    values,
    bucket: {
      async head(key: string) { const value = values.get(key); return value ? { key, size: value.bytes.length, httpEtag: `etag-${key}` } : null; },
      async put(key: string, value: Uint8Array, options?: { httpMetadata?: { contentType?: string } }) { values.set(key, { bytes: new Uint8Array(value), contentType: options?.httpMetadata?.contentType }); return { key }; },
      async delete(key: string | string[]) { for (const item of Array.isArray(key) ? key : [key]) values.delete(item); },
      async get(key: string) {
        const value = values.get(key);
        if (!value) return null;
        return {
          body: new Blob([value.bytes.buffer.slice(value.bytes.byteOffset, value.bytes.byteOffset + value.bytes.byteLength) as ArrayBuffer]).stream(),
          httpEtag: `etag-${key}`,
          writeHttpMetadata(headers: Headers) { if (value.contentType) headers.set('content-type', value.contentType); },
        };
      },
    },
  };
}

/** A stateful in-memory vault_blobs D1 table for testing D1 blob storage. */
function blobStore() {
  const store = new Map<string, { bytes: ArrayBuffer; mime_type: string }>();
  const db = DB((sql: string, params: unknown[]) => {
    if (sql.includes('SELECT 1 AS ok FROM vault_blobs'))
      return { first: store.has(params[0] as string) ? { ok: 1 } : null };
    if (sql.includes('INSERT INTO vault_blobs')) {
      store.set(params[0] as string, { bytes: params[2] as ArrayBuffer, mime_type: params[1] as string });
      return { run: {} };
    }
    if (sql.includes('SELECT bytes, mime_type FROM vault_blobs'))
      return { first: store.get(params[0] as string) ?? null };
    if (sql.includes('DELETE FROM vault_blobs')) {
      store.delete(params[0] as string);
      return { run: {} };
    }
    return {};
  });
  return { store, db };
}

beforeEach(() => {
  vi.stubEnv('PAPERTRAIL_RUNTIME', 'cloudflare');
  delete (globalThis as { __papertrailCloudReady?: unknown }).__papertrailCloudReady;
});
afterEach(() => {
  vi.unstubAllEnvs();
  delete (globalThis as { __papertrailCloudReady?: unknown }).__papertrailCloudReady;
});

describe('Cloudflare R2 storage adapter (VAULT_BUCKET present)', () => {
  it('uses a hash-named R2 object, preserves the mime type, deduplicates and reads it back', async () => {
    const r2 = bucket();
    const sha = 'a'.repeat(64);
    expect(originalKey(sha, 'pdf')).toBe(`${sha}.pdf`);
    await expect(Promise.resolve().then(() => originalKey('bad', 'pdf'))).rejects.toThrow(/64 lowercase/);

    const first = await storeOriginal(Uint8Array.from([1, 2, 3]), sha, { ext: 'pdf', mime: 'application/pdf' }, { env: { DB: DB(() => ({})), VAULT_BUCKET: r2.bucket } as never });
    expect(first).toEqual({ path: `r2://${sha}.pdf`, key: `${sha}.pdf`, created: true });
    expect(r2.values.get(`${sha}.pdf`)).toMatchObject({ bytes: Uint8Array.from([1, 2, 3]), contentType: 'application/pdf' });

    const duplicate = await storeOriginal(Uint8Array.from([9]), sha, { ext: 'pdf', mime: 'application/pdf' }, { env: { DB: DB(() => ({})), VAULT_BUCKET: r2.bucket } as never });
    expect(duplicate.created).toBe(false);
    const response = await readOriginal(first.path, { env: { DB: DB(() => ({})), VAULT_BUCKET: r2.bucket } as never });
    expect(response?.headers.get('content-type')).toBe('application/pdf');
    expect(Array.from(new Uint8Array(await response!.arrayBuffer()))).toEqual([1, 2, 3]);
    expect(await removeOriginal(first, { env: { DB: DB(() => ({})), VAULT_BUCKET: r2.bucket } as never })).toBe(true);
    expect(r2.values.size).toBe(0);
  });
});

describe('Cloudflare D1 blob storage (no VAULT_BUCKET)', () => {
  it('stores documents in vault_blobs when VAULT_BUCKET is absent, and reads them back', async () => {
    const { store, db } = blobStore();
    const sha = 'c'.repeat(64);
    const env = { DB: db } as never;

    // Store
    const first = await storeOriginal(Uint8Array.from([4, 5, 6]), sha, { ext: 'txt', mime: 'text/plain' }, { env });
    expect(first).toEqual({ path: `d1://${sha}.txt`, key: `${sha}.txt`, created: true });
    expect(store.size).toBe(1);

    // Dedup: same hash → not stored again
    const dup = await storeOriginal(Uint8Array.from([9]), sha, { ext: 'txt', mime: 'text/plain' }, { env });
    expect(dup.created).toBe(false);
    expect(store.size).toBe(1);

    // Read back
    const response = await readOriginal(first.path, { env });
    expect(response?.status).toBe(200);
    expect(response?.headers.get('content-type')).toBe('text/plain');
    expect(Array.from(new Uint8Array(await response!.arrayBuffer()))).toEqual([4, 5, 6]);

    // Remove only entries that were created by this call
    expect(await removeOriginal(first, { env })).toBe(true);
    expect(store.size).toBe(0);
  });

  it('does not remove a blob that was not created by the call (created = false)', async () => {
    const { store, db } = blobStore();
    const sha = 'd'.repeat(64);
    const env = { DB: db } as never;
    // Simulate a blob that already existed (created = false)
    const existing: Parameters<typeof removeOriginal>[0] = { path: `d1://${sha}.pdf`, key: `${sha}.pdf`, created: false };
    store.set(`${sha}.pdf`, { bytes: new ArrayBuffer(1), mime_type: 'application/pdf' });
    expect(await removeOriginal(existing, { env })).toBe(false);
    expect(store.size).toBe(1); // not deleted
  });

  it('readOriginal returns null for local filesystem paths and unknown prefixes', async () => {
    const { db } = blobStore();
    expect(await readOriginal('./data/vault/abc.pdf', { env: { DB: db } as never })).toBeNull();
    expect(await readOriginal('', { env: { DB: db } as never })).toBeNull();
  });
});

describe('Cloudflare D1 query adapter', () => {
  it('uses positional bindings twice for each keyword in the merchant and item predicates', async () => {
    let seen: unknown[] = [];
    const db = DB((sql, params) => {
      if (sql.includes('FROM receipts r WHERE')) seen = params;
      return { all: [] };
    });
    const filter = {
      intent: 'find', dateRange: null, amount: {},
      keywords: [{ word: 'coffee', variants: ['coffee'] }],
    } as never;
    const result = await cloudRetrieveReceipts(db as never, filter);
    expect(result).toEqual({ rows: [], truncated: false, excludedForReview: 0 });
    expect(seen).toEqual(['%coffee%', '%coffee%', 21]);
  });

  it('maps D1 receipt lookup rows to the same null-or-id API', async () => {
    const db = DB((sql) => ({ first: sql.includes('file_sha256') ? { id: 9 } : null }));
    expect(await cloudFindReceiptIdByHash(db as never, 'b'.repeat(64))).toBe(9);
  });
});

describe('Cloudflare demo mode and migrations', () => {
  it('registers four D1 migration files including vault_blobs and personal_docs', () => {
    expect(CLOUDFLARE_MIGRATIONS_DIR).toBe('migrations/d1');
    expect(CLOUDFLARE_MIGRATIONS).toEqual(['0001_init.sql', '0002_recurring.sql', '0003_vault_blobs.sql', '0004_personal_docs.sql', '0005_personal_document_vault.sql']);
  });

  it('seeds the four sample receipts via R2 when VAULT_BUCKET is present', async () => {
    const r2 = bucket();
    let nextId = 0;
    const db = DB((sql) => {
      if (sql.includes('SELECT 1 AS ok FROM receipts LIMIT 1')) return { first: null };
      if (sql.includes('SELECT id FROM receipts WHERE file_sha256')) return { first: null };
      if (sql.includes('INSERT INTO receipts')) return { first: { id: ++nextId } };
      if (sql.includes('SELECT id, merchant, merchant_key')) return { first: null };
      return {};
    });
    const env = { DB: db, VAULT_BUCKET: r2.bucket, PAPERTRAIL_DEMO_MODE: 'true' } as never;
    await ensureCloudReady(env);
    expect(nextId).toBe(4);
    expect(r2.values.size).toBe(4);
    // Idempotent: second call does nothing
    await ensureCloudReady(env);
    expect(nextId).toBe(4);
  });

  it('seeds the four sample receipts via D1 blobs when VAULT_BUCKET is absent', async () => {
    let nextId = 0;
    let blobInserts = 0;
    const db = DB((sql) => {
      if (sql.includes('SELECT 1 AS ok FROM receipts LIMIT 1')) return { first: null };
      if (sql.includes('SELECT id FROM receipts WHERE file_sha256')) return { first: null };
      if (sql.includes('SELECT 1 AS ok FROM vault_blobs')) return { first: null };
      if (sql.includes('INSERT INTO vault_blobs')) { blobInserts++; return { run: {} }; }
      if (sql.includes('INSERT INTO receipts')) return { first: { id: ++nextId } };
      if (sql.includes('SELECT id, merchant, merchant_key')) return { first: null };
      return {};
    });
    const env = { DB: db, PAPERTRAIL_DEMO_MODE: 'true' } as never; // no VAULT_BUCKET
    await ensureCloudReady(env);
    expect(nextId).toBe(4);
    expect(blobInserts).toBe(4);
  });
});

describe('workerless PDF text extractor', () => {
  it('reads ordinary text-showing PDF operators with no pdfjs worker', async () => {
    expect(await extractPdfTextPure(buildPdf(['Cloud PDF Shop', 'Total  $7.00']))).toContain('Cloud PDF Shop');
  });

  it('reads a FlateDecode text stream through DecompressionStream', async () => {
    const stream = Buffer.from('BT /F1 12 Tf (Compressed Cloud Shop) Tj (Total  $8.00) Tj ET', 'latin1');
    const compressed = deflateSync(stream).toString('latin1');
    const pdf = Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n${compressed}\nendstream\nendobj\n%%EOF`, 'latin1');
    expect(await extractPdfTextPure(pdf)).toContain('Compressed Cloud Shop');
  });
});
