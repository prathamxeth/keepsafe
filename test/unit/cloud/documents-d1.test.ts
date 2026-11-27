// The Personal Vault on the Cloudflare runtime. A D1 shim over in-memory SQLite runs the real
// migrations/d1/*.sql files, so this exercises the D1 migration, d1Store, D1 blob storage
// (vault_blobs), the cloud calendar scope and the ask path against real SQL, not hand-written stubs.
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { Database as Db } from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodePassphraseHeader } from '@/lib/documents/passphraseHeader';
import { unfold } from '@/lib/ics/fold';
import { buildPdf } from '../../helpers/pdf';

/** The slice of the D1 API this code uses, backed by better-sqlite3. */
function d1Shim(db: Db) {
  return {
    prepare(sql: string) {
      let params: unknown[] = [];
      const statement = {
        bind(...values: unknown[]) {
          params = values.map((v) => (v instanceof ArrayBuffer ? Buffer.from(v) : v));
          return statement;
        },
        async all<T>() {
          return { results: db.prepare(sql).all(...params) as T[] };
        },
        async first<T>() {
          return (db.prepare(sql).get(...params) as T | undefined) ?? null;
        },
        async run() {
          const r = db.prepare(sql).run(...params);
          return { success: true, meta: { last_row_id: Number(r.lastInsertRowid), changes: r.changes } };
        },
      };
      return statement;
    },
  };
}

let sqlite: Db;
let env: { DB: ReturnType<typeof d1Shim>; VAULT_BUCKET?: unknown };

vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: async () => ({ env }) }));
vi.mock('@/lib/cloud/bootstrap', () => ({ ensureCloudDatabase: async () => env.DB, ensureCloudReady: async () => env }));

const PASS = 'correct horse battery staple';
const PASSPORT = `PASSPORT\nPassport No: L1234567\nSurname\nVERMA\nGiven Names\nASHA\nDate of Birth 17 May 1990\nDate of Expiry 11 Apr 2031`;
const pdfOf = (text: string): Uint8Array => buildPdf(text.split('\n'));

beforeEach(() => {
  sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  const dir = path.join(process.cwd(), 'migrations', 'd1');
  for (const f of fs.readdirSync(dir).sort()) sqlite.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
  env = { DB: d1Shim(sqlite) };
  vi.stubEnv('PAPERTRAIL_RUNTIME', 'cloudflare');
});
afterEach(() => {
  sqlite.close();
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function upload(text = PASSPORT, extra: Record<string, string> = {}, bytes = pdfOf(text)) {
  const { handleCreateDocument } = await import('@/lib/api/documents');
  const form = new FormData();
  form.append('file', new File([bytes as unknown as BlobPart], 'passport.pdf', { type: 'application/pdf' }));
  form.append('passphrase', PASS);
  for (const [k, v] of Object.entries(extra)) form.append(k, v);
  const res = await handleCreateDocument(new Request('http://localhost/api/documents', { method: 'POST', body: form }));
  return { res, body: (await res.json()) as Record<string, any> };
}

describe('D1 migrations', () => {
  it('apply in order and create personal_documents beside vault_blobs', () => {
    const tables = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>).map((t) => t.name);
    expect(tables).toEqual(expect.arrayContaining(['personal_documents', 'vault_blobs', 'receipts']));
    expect(fs.readdirSync('migrations/d1').sort()).toEqual(['0001_init.sql', '0002_recurring.sql', '0003_vault_blobs.sql', '0004_personal_docs.sql', '0005_personal_document_vault.sql']);
  });
});

describe('Personal Vault on D1', () => {
  it('stores a document through the Worker path, with the file encrypted inside vault_blobs', async () => {
    const { res, body } = await upload();
    expect(res.status).toBe(201);
    expect(body).toMatchObject({ status: 'created', id: 1 });
    const row = sqlite.prepare('SELECT * FROM personal_documents').get() as Record<string, string>;
    expect(row).toMatchObject({ doc_type: 'passport', identifier_masked: 'XXXX4567', expires_on: '2031-04-11' });
    expect(row.stored_path.startsWith('d1://') && row.stored_path.endsWith('.enc')).toBe(true);
    const blob = sqlite.prepare('SELECT * FROM vault_blobs').get() as { storage_key: string; mime_type: string; bytes: Buffer };
    expect(row.stored_path).toBe(`d1://${blob.storage_key}`);
    expect(blob.mime_type).toBe('application/octet-stream');
    for (const needle of ['%PDF', 'L1234567', 'PASSPORT']) expect(blob.bytes.includes(Buffer.from(needle)), needle).toBe(false);
    expect(JSON.stringify(row)).not.toContain('L1234567');
  });

  it('reveals the details and returns the identical file, reading the blob back from D1', async () => {
    const bytes = pdfOf(PASSPORT);
    await upload(PASSPORT, {}, bytes);
    const { handleRevealDocument, handleDocumentFile, handleListDocuments } = await import('@/lib/api/documents');
    const post = (u: string, pass = PASS) => new Request(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passphrase: pass }) });
    const revealed = (await (await handleRevealDocument(post('http://localhost/api/documents/1'), '1')).json()) as any;
    expect(revealed.details).toMatchObject({ identifier: 'L1234567', dob: '1990-05-17', filename: 'passport.pdf' });
    expect((await handleRevealDocument(post('http://localhost/api/documents/1', 'not the passphrase'), '1')).status).toBe(401);
    const file = await handleDocumentFile(post('http://localhost/api/documents/1/file'), '1');
    expect(Buffer.from(await file.arrayBuffer()).equals(Buffer.from(bytes))).toBe(true);
    const list = await handleListDocuments(new Request('http://localhost/api/documents', { headers: { 'x-vault-passphrase': encodePassphraseHeader(PASS) } }));
    expect(((await list.json()) as any).documents).toHaveLength(1);
    sqlite.prepare('DELETE FROM vault_blobs').run();
    expect(((await (await handleDocumentFile(post('http://localhost/api/documents/1/file'), '1')).json()) as any).error).toBe('file_missing');
  });

  it('treats the same file as a duplicate and keeps one blob', async () => {
    await upload();
    const again = await upload();
    expect(again.body).toEqual({ status: 'duplicate', id: 1 });
    expect((sqlite.prepare('SELECT COUNT(*) AS n FROM vault_blobs').get() as { n: number }).n).toBe(1);
  });

  it('refuses a file too big for a D1 row, and stores nothing', async () => {
    const big = new Uint8Array(2 * 1024 * 1024 + 10);
    big.set(new TextEncoder().encode('%PDF-1.4\n'));
    const { res, body } = await upload(PASSPORT, {}, big);
    expect(res.status).toBe(413);
    expect(body.reason).toBe('file_too_large');
    expect((sqlite.prepare('SELECT COUNT(*) AS n FROM personal_documents').get() as { n: number }).n).toBe(0);
    expect((sqlite.prepare('SELECT COUNT(*) AS n FROM vault_blobs').get() as { n: number }).n).toBe(0);
  });

  it('applies the D1 size limit only when there is no R2 bucket', async () => {
    const { exceedsBlobLimit, D1_BLOB_LIMIT_BYTES } = await import('@/lib/documents/blob');
    expect(await exceedsBlobLimit(D1_BLOB_LIMIT_BYTES)).toBe(false);
    expect(await exceedsBlobLimit(D1_BLOB_LIMIT_BYTES + 1)).toBe(true);
    env.VAULT_BUCKET = {};
    expect(await exceedsBlobLimit(50 * 1024 * 1024)).toBe(false);
  });

  it('cannot read text from an image in a Worker, so it saves the file flagged for review', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const { res, body } = await upload(PASSPORT, { doc_type: 'passport', expires_on: '2031-04-11' }, png);
    expect(res.status).toBe(201);
    expect(body.status).toBe('needs_review');
    expect(body.review_reasons).toContain('no_readable_text');
    expect(sqlite.prepare('SELECT expires_on FROM personal_documents').get()).toEqual({ expires_on: '2031-04-11' });
  });
});

describe('cloud calendar scope', () => {
  const get = async (query: string) => (await import('@/lib/cloud/calendar')).handleCloudBulkCalendar(new Request(`http://localhost/api/calendar.ics${query}`));

  it('adds document events with 90, 30 and 7 day VALARMs for scope=documents', async () => {
    await upload();
    const res = await get('?scope=documents&from=2025-01-01');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain('papertrail-documents.ics');
    const ics = unfold(await res.text());
    expect(ics).toContain('UID:document-1-expiry@papertrail.local');
    expect([...ics.matchAll(/TRIGGER:(-P\d+D)/g)].map((m) => m[1])).toEqual(['-P90D', '-P30D', '-P7D']);
    for (const secret of ['L1234567', 'ASHA', 'VERMA', '1990']) expect(ics, secret).not.toContain(secret);
    expect(unfold(await (await get('?scope=documents&from=2025-01-01&alarm=none')).text())).not.toContain('VALARM');
  });

  it('leaves the default scope receipts-only, and rejects an unknown scope', async () => {
    await upload();
    expect((await get('?from=2025-01-01')).status).toBe(404);
    expect((await get('?scope=receipts&from=2025-01-01')).status).toBe(404);
    expect((await get('?scope=nope')).status).toBe(400);
    expect((await get('?scope=all&alarm=99')).status).toBe(400);
    expect((await get('?scope=all&from=2025-01-01')).status).toBe(200);
  });
});

describe('cloud ask', () => {
  it('answers from non-sensitive metadata without a passphrase', async () => {
    await upload();
    const { handleAsk } = await import('@/lib/api/ask');
    const res = await handleAsk(new Request('http://localhost/api/ask', { method: 'POST', body: JSON.stringify({ question: 'When does my passport expire?' }) }), { today: () => '2025-01-01' });
    const body = (await res.json()) as any;
    expect(body.status).toBe('answered');
    expect(body.answer).toContain('2031-04-11');
    expect(JSON.stringify(body)).not.toMatch(/L1234567|1990/);
  });

  it('rejects the deprecated passphrase header', async () => {
    const { handleAsk } = await import('@/lib/api/ask');
    const res = await handleAsk(new Request('http://localhost/api/ask', { method: 'POST', body: JSON.stringify({ question: 'When does my passport expire?' }), headers: { 'x-vault-passphrase': encodePassphraseHeader(PASS) } }));
    expect(res.status).toBe(400);
  });
});
