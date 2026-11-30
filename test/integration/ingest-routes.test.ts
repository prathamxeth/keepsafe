// Tasks 3.11, 3.12, 3.14: the upload and email route handlers, called with Request objects.
// The handlers use getDb(), so the environment is set to a temp folder before the modules are
// imported (lib/config reads it once). Assertions use returned receipt ids, not table-wide counts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { fixtureBytes } from '../helpers/fixtures';
import { buildPdf } from '../helpers/pdf';

let root: string;
let upload: typeof import('@/app/api/ingest/upload/route') & typeof import('@/lib/api/upload');
let email: typeof import('@/app/api/ingest/email/route') & typeof import('@/lib/api/email');
let getDb: typeof import('@/lib/db/connection').getDb;
let MAX: number;

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-routes-'));
  vi.stubEnv('PAPERTRAIL_DB_PATH', path.join(root, 'db', 'papertrail.db'));
  vi.stubEnv('PAPERTRAIL_VAULT_DIR', path.join(root, 'vault'));
  vi.stubEnv('INBOX_DIR', path.join(root, 'inbox'));
  vi.resetModules();
  upload = { ...(await import('@/app/api/ingest/upload/route')), ...(await import('@/lib/api/upload')) };
  email = { ...(await import('@/app/api/ingest/email/route')), ...(await import('@/lib/api/email')) };
  ({ getDb } = await import('@/lib/db/connection'));
  ({ MAX_INGEST_BYTES: MAX } = await import('@/lib/config'));
});

afterAll(() => {
  getDb().close();
  delete (globalThis as { __papertrailDb?: unknown }).__papertrailDb;
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
type Result = { filename: string; status: string; sha256: string | null; receiptId: number | null; reasons: string[] };

const pdfReceipt = (merchant: string, total: string): Uint8Array =>
  buildPdf([merchant, 'Date: 2024-05-01', `Item  ${total}`, `Total  ${total}`]);

function uploadRequest(files: { name: string; bytes: Uint8Array; type?: string }[], headers: HeadersInit = {}): Request {
  const form = new FormData();
  for (const f of files) form.append('files', new File([f.bytes as BlobPart], f.name, { type: f.type ?? 'application/octet-stream' }));
  return new Request('http://localhost/api/ingest/upload', { method: 'POST', headers, body: form });
}

const emailRequest = (payload: unknown, headers: HeadersInit = {}): Request =>
  new Request('http://localhost/api/ingest/email', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(payload),
  });

async function results(res: Response): Promise<Result[]> {
  return ((await res.json()) as { results: Result[] }).results;
}

const receiptRow = (id: number) =>
  getDb().prepare('SELECT * FROM receipts WHERE id = ?').get(id) as Record<string, unknown> | undefined;

const b64 = (b: Uint8Array): string => Buffer.from(b).toString('base64');
const body = (order: number): string => `${fixtureBytes('edge-leap-day').toString('utf8')}Order #${order}\n`;
const baseEmail = { from: 'shop@example.com', subject: 'Your receipt' };

// ---------------------------------------------------------------------------
// POST /api/ingest/upload
// ---------------------------------------------------------------------------
describe('POST /api/ingest/upload', () => {
  it('403: rejects a cross-site browser POST before parsing its body', async () => {
    const res = await upload.POST(uploadRequest([{ name: 'blocked.pdf', bytes: pdfReceipt('Blocked Upload', '$2.00') }], { origin: 'https://attacker.example' }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'cross_origin_forbidden' });
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('201: stores a PDF receipt and returns one result per file, in request order', async () => {
    const a = pdfReceipt('Upload Shop A', '$2.00');
    const b = pdfReceipt('Upload Shop B', '$3.00');
    const res = await upload.POST(uploadRequest([{ name: 'a.pdf', bytes: a }, { name: 'b.pdf', bytes: b }]));
    expect(res.status).toBe(201);
    const r = await results(res);
    expect(r.map((x) => x.filename)).toEqual(['a.pdf', 'b.pdf']);
    expect(r.map((x) => x.status)).toEqual(['created', 'created']);
    expect(receiptRow(r[0].receiptId!)).toMatchObject({ merchant: 'Upload Shop A', total_minor: 200, source: 'upload', mime_type: 'application/pdf' });
    expect(receiptRow(r[1].receiptId!)).toMatchObject({ merchant: 'Upload Shop B', total_minor: 300 });
  });

  it('200: every file a duplicate returns the existing receipt ids', async () => {
    const bytes = pdfReceipt('Upload Dup Shop', '$4.00');
    const first = await results(await upload.POST(uploadRequest([{ name: 'd.pdf', bytes }])));
    const res = await upload.POST(uploadRequest([{ name: 'renamed.pdf', bytes }]));
    expect(res.status).toBe(200);
    expect(await results(res)).toEqual([
      expect.objectContaining({ status: 'duplicate', receiptId: first[0].receiptId, filename: 'renamed.pdf' }),
    ]);
  });

  it('201 for a mix: a new file, a duplicate and a rejected file each get their own result', async () => {
    const dup = pdfReceipt('Upload Mix Shop', '$5.00');
    await upload.POST(uploadRequest([{ name: 'm.pdf', bytes: dup }]));
    const res = await upload.POST(
      uploadRequest([
        { name: 'm.pdf', bytes: dup },
        { name: 'new.pdf', bytes: pdfReceipt('Upload Mix Shop Two', '$6.00') },
        { name: 'notes.bin', bytes: Uint8Array.from([0xff, 0xfe, 0x00, 0x01]) },
      ]),
    );
    expect(res.status).toBe(201);
    expect((await results(res)).map((x) => x.status)).toEqual(['duplicate', 'created', 'rejected']);
  });

  it('422: every file rejected, by magic bytes and not by name or declared type', async () => {
    const res = await upload.POST(
      uploadRequest([
        { name: 'fake.pdf', bytes: Uint8Array.from([0xff, 0xfe, 0x00, 0x01]), type: 'application/pdf' },
        { name: 'receipt.pdf', bytes: fixtureBytes('edge-jpy'), type: 'application/pdf' }, // plain text named .pdf
      ]),
    );
    expect(res.status).toBe(422);
    const r = await results(res);
    expect(r.map((x) => x.status)).toEqual(['rejected', 'rejected']);
    expect(r.every((x) => x.reasons.includes('unsupported_type'))).toBe(true);
  });

  it('422: a file that fails validation is failed, and nothing is stored', async () => {
    // A PDF whose total is negative breaks the schema's non-negative rule, so it is quarantined.
    const bytes = buildPdf(['Refund Shop', 'Date: 2024-05-01', 'Item  $3.50', 'Total  -$3.50']);
    const res = await upload.POST(uploadRequest([{ name: 'refund.pdf', bytes }]));
    expect(res.status).toBe(422);
    const [r] = await results(res);
    expect(r).toMatchObject({ status: 'failed', receiptId: null });
    expect(fs.readdirSync(path.join(root, 'inbox', '.failed')).some((f) => f.endsWith('refund.pdf'))).toBe(true);
  });

  it('413: a file over 10 MB is rejected as file_too_large', async () => {
    const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(MAX, 0x20)]);
    const res = await upload.POST(uploadRequest([{ name: 'big.pdf', bytes: big }]));
    expect(res.status).toBe(413);
    expect(await results(res)).toEqual([
      expect.objectContaining({ status: 'rejected', reasons: ['file_too_large'], sha256: null, receiptId: null }),
    ]);
  });

  it('400: not multipart/form-data', async () => {
    const res = await upload.POST(
      new Request('http://localhost/api/ingest/upload', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_request' });
  });

  it('400: multipart with no files part, or only a text field named files', async () => {
    const none = new FormData();
    none.append('other', new File(['x'], 'x.pdf'));
    expect((await upload.POST(new Request('http://localhost/x', { method: 'POST', body: none }))).status).toBe(400);
    const text = new FormData();
    text.append('files', 'just a string');
    expect((await upload.POST(new Request('http://localhost/x', { method: 'POST', body: text }))).status).toBe(400);
  });

  it('400: a multipart header with a body that cannot be parsed', async () => {
    const res = await upload.POST(
      new Request('http://localhost/x', { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=abc' }, body: 'garbage' }),
    );
    expect(res.status).toBe(400);
  });

  it('500: an unexpected exception returns internal_error and no details', async () => {
    vi.resetModules();
    vi.doMock('@/lib/ingest/ingestFile', () => ({
      ingestFile: async () => {
        throw new Error('secret internal detail');
      },
    }));
    try {
      const mocked = await import('@/app/api/ingest/upload/route');
      const res = await mocked.POST(uploadRequest([{ name: 'a.pdf', bytes: pdfReceipt('Boom Shop', '$1.00') }]));
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: 'internal_error' });
    } finally {
      vi.doUnmock('@/lib/ingest/ingestFile');
      vi.resetModules();
    }
  });
});

// ---------------------------------------------------------------------------
// POST /api/ingest/email
// ---------------------------------------------------------------------------
describe('POST /api/ingest/email', () => {
  it('403: rejects a cross-site browser POST before parsing its JSON', async () => {
    const res = await email.POST(emailRequest({ ...baseEmail, body: body(999) }, { origin: 'https://attacker.example' }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'cross_origin_forbidden' });
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('201: ingests the body as its own document and keeps from and subject in source_meta only', async () => {
    const res = await email.POST(emailRequest({ ...baseEmail, body: body(1001), receivedAt: '2024-05-01T10:00:00Z' }));
    expect(res.status).toBe(201);
    const [r] = await results(res);
    expect(r.status).toBe('created');
    expect(r.filename).toMatch(/^email-[0-9a-f]{8}\.txt$/);
    const row = receiptRow(r.receiptId!)!;
    expect(row).toMatchObject({ source: 'email', merchant: 'Pixel Tech', total_minor: 2499 });
    expect(JSON.parse(row.source_meta as string).email).toEqual({
      from: 'shop@example.com',
      subject: 'Your receipt',
      receivedAt: '2024-05-01T10:00:00Z',
    });
    expect(row.merchant).not.toBe('shop@example.com');
  });

  it('200 for the same payload twice, and a changed order number creates a new receipt (AC 1.3)', async () => {
    const first = await results(await email.POST(emailRequest({ ...baseEmail, body: body(2001) })));
    const again = await email.POST(emailRequest({ ...baseEmail, body: body(2001), receivedAt: '2030-01-01T00:00:00Z' }));
    expect(again.status).toBe(200);
    expect(await results(again)).toEqual([expect.objectContaining({ status: 'duplicate', receiptId: first[0].receiptId })]);

    const changed = await email.POST(emailRequest({ ...baseEmail, body: body(2002) }));
    expect(changed.status).toBe(201);
    const [r] = await results(changed);
    expect(r.status).toBe('created');
    expect(r.receiptId).not.toBe(first[0].receiptId);
  });

  it('reads an HTML body when bodyFormat is html', async () => {
    const html = '<html><body><p>Html Shop</p><p>Date: 2024-06-02</p><p>Tea  $2.00</p><p>Total  $2.00</p></body></html>';
    const res = await email.POST(emailRequest({ ...baseEmail, body: html, bodyFormat: 'html' }));
    expect(res.status).toBe(201);
    const [r] = await results(res);
    expect(r.filename).toMatch(/\.html$/);
    expect(receiptRow(r.receiptId!)).toMatchObject({ merchant: 'Html Shop', total_minor: 200, mime_type: 'text/html' });
  });

  it('ingests each attachment as its own receipt, in order, and the body too', async () => {
    const res = await email.POST(
      emailRequest({
        ...baseEmail,
        body: body(3001),
        attachments: [
          { filename: 'one.pdf', contentType: 'application/pdf', contentBase64: b64(pdfReceipt('Mail Shop One', '$7.00')) },
          { filename: 'two.pdf', contentType: 'application/pdf; name=two.pdf', contentBase64: b64(pdfReceipt('Mail Shop Two', '$8.00')) },
        ],
      }),
    );
    expect(res.status).toBe(201);
    const r = await results(res);
    expect(r.map((x) => x.status)).toEqual(['created', 'created', 'created']);
    expect(r.slice(1).map((x) => x.filename)).toEqual(['one.pdf', 'two.pdf']);
    expect(receiptRow(r[1].receiptId!)).toMatchObject({ merchant: 'Mail Shop One', source: 'email' });
  });

  it('rejects a body with no receipt data when attachments exist, and the attachments decide the status', async () => {
    const res = await email.POST(
      emailRequest({
        ...baseEmail,
        body: 'Hi, your receipt is attached. Thanks for shopping with us!',
        attachments: [{ filename: 'r.pdf', contentType: 'application/pdf', contentBase64: b64(pdfReceipt('Attach Only Shop', '$9.00')) }],
      }),
    );
    expect(res.status).toBe(201);
    const r = await results(res);
    expect(r[0]).toMatchObject({ status: 'rejected', reasons: ['no_receipt_in_body'] });
    expect(r[1].status).toBe('created');
  });

  it('a body with no receipt data and no attachments is still ingested, flagged for review', async () => {
    const res = await email.POST(emailRequest({ ...baseEmail, body: 'Just saying hello, no receipt here. 3' }));
    expect(res.status).toBe(201);
    expect((await results(res))[0].status).toBe('needs_review');
  });

  it('422 when everything is rejected: a bad body with a bad attachment', async () => {
    const res = await email.POST(
      emailRequest({
        ...baseEmail,
        body: 'Hello there',
        attachments: [{ filename: 'x.pdf', contentType: 'application/pdf', contentBase64: 'not*base64!' }],
      }),
    );
    expect(res.status).toBe(422);
    expect((await results(res)).map((x) => x.reasons)).toEqual([['no_receipt_in_body'], ['invalid_base64']]);
  });

  it('invalid base64 rejects that attachment only', async () => {
    const res = await email.POST(
      emailRequest({
        ...baseEmail,
        body: '',
        attachments: [
          { filename: 'bad.pdf', contentType: 'application/pdf', contentBase64: 'AAAA=AAA' },
          { filename: 'truncated.pdf', contentType: 'application/pdf', contentBase64: 'abc' },
          { filename: 'good.pdf', contentType: 'application/pdf', contentBase64: b64(pdfReceipt('Mixed Mail Shop', '$1.50')) },
        ],
      }),
    );
    expect(res.status).toBe(201);
    const r = await results(res);
    expect(r.map((x) => x.status)).toEqual(['rejected', 'rejected', 'created']);
    expect(r[0].reasons).toEqual(['invalid_base64']);
    expect(r[1].reasons).toEqual(['invalid_base64']);
  });

  it('rejects an attachment whose type is unsupported or whose bytes are not what it claims', async () => {
    const res = await email.POST(
      emailRequest({
        ...baseEmail,
        body: '',
        attachments: [
          { filename: 'a.zip', contentType: 'application/zip', contentBase64: b64(Buffer.from('PK')) },
          { filename: 'liar.pdf', contentType: 'application/pdf', contentBase64: b64(fixtureBytes('edge-jpy')) },
        ],
      }),
    );
    expect(res.status).toBe(422);
    expect((await results(res)).map((x) => x.reasons)).toEqual([['unsupported_type'], ['unsupported_type']]);
  });

  it('413 for an attachment over 10 MB', async () => {
    const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(MAX, 0x20)]);
    const res = await email.POST(
      emailRequest({ ...baseEmail, body: '', attachments: [{ filename: 'big.pdf', contentType: 'application/pdf', contentBase64: b64(big) }] }),
    );
    expect(res.status).toBe(413);
    expect((await results(res))[0].reasons).toEqual(['file_too_large']);
  });

  describe('400 invalid_request', () => {
    const cases: [string, unknown][] = [
      ['a missing from', { subject: 's', body: 'b' }],
      ['an empty from', { from: '', subject: 's', body: 'b' }],
      ['a missing subject', { from: 'a@b.c', body: 'b' }],
      ['a missing body', { from: 'a@b.c', subject: 's' }],
      ['an unknown key', { ...baseEmail, body: 'b', extra: 1 }],
      ['a bad bodyFormat', { ...baseEmail, body: 'b', bodyFormat: 'markdown' }],
      ['a bad receivedAt', { ...baseEmail, body: 'b', receivedAt: 'yesterday' }],
      ['an attachment without content', { ...baseEmail, body: 'b', attachments: [{ filename: 'a.pdf', contentType: 'application/pdf' }] }],
      ['an empty body and no attachments', { ...baseEmail, body: '' }],
      ['a non-object payload', ['not', 'an', 'object']],
    ];
    it.each(cases)('%s', async (_name, payload) => {
      const res = await email.POST(emailRequest(payload));
      expect(res.status).toBe(400);
      const json = (await res.json()) as { error: string; issues: unknown[] };
      expect(json.error).toBe('invalid_request');
      expect(json.issues.length).toBeGreaterThan(0);
    });

    it('invalid JSON', async () => {
      const res = await email.POST(new Request('http://localhost/x', { method: 'POST', body: '{not json' }));
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: 'invalid_request' });
    });
  });

  it('500: an unexpected exception returns internal_error and no details', async () => {
    vi.resetModules();
    vi.doMock('@/lib/ingest/ingestFile', () => ({
      ingestFile: async () => {
        throw new Error('secret internal detail');
      },
    }));
    try {
      const mocked = await import('@/app/api/ingest/email/route');
      const res = await mocked.POST(emailRequest({ ...baseEmail, body: body(9001) }));
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: 'internal_error' });
    } finally {
      vi.doUnmock('@/lib/ingest/ingestFile');
      vi.resetModules();
    }
  });
});

describe('injected database', () => {
  it('handleUpload and handleEmail use the handle they are given, not getDb()', async () => {
    const { freshDb } = await import('../helpers/db');
    const db = freshDb();
    try {
      const up = await upload.handleUpload(uploadRequest([{ name: 'i.pdf', bytes: pdfReceipt('Injected Shop', '$1.00') }]), db);
      expect(up.status).toBe(201);
      const mail = await email.handleEmail(emailRequest({ ...baseEmail, body: body(7001) }), db);
      expect(mail.status).toBe(201);
      expect((db.prepare('SELECT COUNT(*) AS n FROM receipts').get() as { n: number }).n).toBe(2);
      expect(getDb().prepare("SELECT COUNT(*) AS n FROM receipts WHERE merchant = 'Injected Shop'").get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  });
});

// ---------------------------------------------------------------------------
// One ceiling for the whole request (25 MiB), on top of the 10 MB per-file limit
// ---------------------------------------------------------------------------
describe('aggregate request size cap', () => {
  const MIB = 1024 * 1024;
  const filler = (size: number): Buffer => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(size, 0x20)]);
  const receiptCount = (): number => (getDb().prepare('SELECT COUNT(*) AS n FROM receipts').get() as { n: number }).n;

  it('413 body_too_large when several files that are each under 10 MB add up past 25 MiB, and nothing is stored', async () => {
    const before = receiptCount();
    const files = [1, 2, 3].map((n) => ({ name: `part-${n}.pdf`, bytes: filler(9 * MIB) }));
    const res = await upload.POST(uploadRequest(files));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'body_too_large' });
    expect(receiptCount()).toBe(before);
  });

  it('413 body_too_large for a declared Content-Length over the ceiling, without reading the body', async () => {
    const res = await upload.POST(
      new Request('http://localhost/api/ingest/upload', {
        method: 'POST',
        headers: { 'content-type': 'multipart/form-data; boundary=x', 'content-length': String(26 * MIB) },
        body: 'tiny',
      }),
    );
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'body_too_large' });
  });

  it('keeps the per-file 10 MB rule for a single large file under the ceiling', async () => {
    const res = await upload.POST(uploadRequest([{ name: 'big.pdf', bytes: filler(MAX) }]));
    expect(res.status).toBe(413);
    expect((await results(res))[0].reasons).toEqual(['file_too_large']);
  });

  it('400 invalid_request, not 413, for a malformed multipart body of normal size', async () => {
    const res = await upload.POST(new Request('http://localhost/api/ingest/upload', { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=x' }, body: 'not multipart' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_request' });
  });

  it('email: 413 body_too_large when the JSON body is past the ceiling, and nothing is stored', async () => {
    const before = receiptCount();
    const attachments = [1, 2, 3].map((n) => ({ filename: `part-${n}.pdf`, contentType: 'application/pdf', contentBase64: filler(9 * MIB).toString('base64') }));
    const res = await email.POST(emailRequest({ ...baseEmail, body: '', attachments }));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'body_too_large' });
    expect(receiptCount()).toBe(before);
  });

  it('email: counts the text body towards the same ceiling, before any attachment is decoded', async () => {
    const before = receiptCount();
    // 3 x 8,500,002 bytes of attachments plus a 1 MB body is over 25 MiB, but the JSON is still
    // smaller than the stream limit, so this is caught by the aggregate check after parsing.
    const piece = Buffer.alloc(8_500_002, 0x20).toString('base64');
    const attachments = [1, 2, 3].map((n) => ({ filename: `part-${n}.pdf`, contentType: 'application/pdf', contentBase64: piece }));
    const res = await email.POST(emailRequest({ ...baseEmail, body: 'a'.repeat(1_000_000), attachments }));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'body_too_large' });
    expect(receiptCount()).toBe(before);
  });

  it('email: still takes a normal receipt, and still gives a single 10 MB+ attachment its own file_too_large result', async () => {
    const ok = await email.POST(emailRequest({ ...baseEmail, body: body(9101) }));
    expect(ok.status).toBe(201);
    const big = await email.POST(
      emailRequest({ ...baseEmail, body: '', attachments: [{ filename: 'big.pdf', contentType: 'application/pdf', contentBase64: filler(MAX).toString('base64') }] }),
    );
    expect(big.status).toBe(413);
    expect((await results(big))[0].reasons).toEqual(['file_too_large']);
  });
});
