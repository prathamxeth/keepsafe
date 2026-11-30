import { describe, expect, it } from 'vitest';
import { handleShareTarget, buildSharedTextDocument, shareRedirectPath } from '@/lib/api/shareTarget';
import { freshDb } from '../helpers/db';
import { buildPdf } from '../helpers/pdf';

function request(form: FormData, headers: Record<string, string> = {}): Request {
  return new Request('http://localhost:3000/api/ingest/share-target', {
    method: 'POST',
    headers,
    body: form,
  });
}

function fileForm(bytes: Uint8Array, name = 'shared.pdf'): FormData {
  const form = new FormData();
  form.append('files', new File([bytes as BlobPart], name, { type: 'application/pdf' }));
  return form;
}

describe('share target helpers', () => {
  it('builds a text document without inventing a missing part', () => {
    expect(buildSharedTextDocument({ title: 'Receipt', text: 'Total $5.00', url: 'https://example.test/r' })).toBe(
      'Receipt\nTotal $5.00\nSource: https://example.test/r\n',
    );
    expect(buildSharedTextDocument({})).toBe('');
    expect(shareRedirectPath([{ filename: 'x', status: 'created', receiptId: 7, sha256: null, reasons: [] }])).toBe('/?receipt=7&shared=created');
    expect(shareRedirectPath([{ filename: 'x', status: 'rejected', receiptId: null, sha256: null, reasons: ['unsupported_type'] }])).toBe('/?shared=rejected');
  });
});

describe('POST /api/ingest/share-target request size', () => {
  it('413 body_too_large when several files that are each under 10 MB add up past 25 MiB, and nothing is stored', async () => {
    const db = freshDb();
    try {
      const form = new FormData();
      for (const n of [1, 2, 3]) {
        const bytes = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(9 * 1024 * 1024, 0x20)]);
        form.append('files', new File([bytes as BlobPart], `part-${n}.pdf`, { type: 'application/pdf' }));
      }
      const res = await handleShareTarget(request(form, { accept: 'application/json' }), { db });
      expect(res.status).toBe(413);
      expect(await res.json()).toEqual({ error: 'body_too_large' });
      expect((db.prepare('SELECT COUNT(*) AS n FROM receipts').get() as { n: number }).n).toBe(0);
    } finally {
      db.close();
    }
  });
});

describe('POST /api/ingest/share-target', () => {
  it('rejects a cross-site browser request before it can process a share', async () => {
    const db = freshDb();
    try {
      const res = await handleShareTarget(request(fileForm(buildPdf(['Blocked Shop', 'Total $5.00'])), { origin: 'https://attacker.example' }), { db });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'cross_origin_forbidden' });
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(db.prepare('SELECT COUNT(*) AS n FROM receipts').get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  });

  it('accepts a same-origin browser request', async () => {
    const db = freshDb();
    try {
      const res = await handleShareTarget(
        request(fileForm(buildPdf(['Same Origin Shop', 'Date: 2024-05-01', 'Item $5.00', 'Total $5.00'])), { origin: 'http://localhost:3000' }),
        { db },
      );
      expect(res.status).toBe(303);
    } finally {
      db.close();
    }
  });

  it('ingests a shared PDF and redirects 303 to the new receipt', async () => {
    const db = freshDb();
    try {
      const res = await handleShareTarget(request(fileForm(buildPdf(['Share Shop', 'Date: 2024-05-01', 'Item $5.00', 'Total $5.00']))), { db });
      expect(res.status).toBe(303);
      expect(res.headers.get('location')).toMatch(/^\/\?receipt=1&shared=created$/);
      expect(db.prepare('SELECT source, original_filename FROM receipts').get()).toEqual({ source: 'upload', original_filename: 'shared.pdf' });
    } finally {
      db.close();
    }
  });

  it('returns JSON for a Shortcut/CLI client and routes shared title/text/url through ingestion', async () => {
    const db = freshDb();
    try {
      const form = new FormData();
      form.append('title', 'Text Share Shop');
      form.append('text', 'Date: 2024-05-02\nCoffee $5.00\nTotal $5.00');
      form.append('url', 'https://example.test/receipt');
      form.append('response', 'json');
      const res = await handleShareTarget(request(form, { accept: 'application/json' }), { db });
      expect(res.status).toBe(201);
      const body = (await res.json()) as { outcome: string; results: { filename: string; status: string }[] };
      expect(body.outcome).toBe('created');
      expect(body.results).toEqual([expect.objectContaining({ filename: expect.stringMatching(/^share-[0-9a-f]{8}\.txt$/), status: 'created' })]);
      expect(db.prepare('SELECT original_filename, source FROM receipts').get()).toEqual({ original_filename: body.results[0].filename, source: 'email' });
    } finally {
      db.close();
    }
  });

  it('handles a file and text share in request order, and repeat bytes are duplicates', async () => {
    const db = freshDb();
    try {
      const pdf = buildPdf(['File Shop', 'Date: 2024-05-03', 'Cable $6.00', 'Total $6.00']);
      const form = fileForm(pdf);
      form.append('title', 'Text Shop');
      form.append('text', 'Date: 2024-05-04\nTea $2.00\nTotal $2.00');
      form.append('response', 'json');
      const first = await handleShareTarget(request(form, { accept: 'application/json' }), { db });
      expect(first.status).toBe(201);
      expect((await first.clone().json()).results.map((r: { status: string }) => r.status)).toEqual(['created', 'created']);
      const second = await handleShareTarget(request(fileForm(pdf), { accept: 'application/json' }), { db });
      expect(second.status).toBe(200);
      expect((await second.json()).results[0].status).toBe('duplicate');
    } finally {
      db.close();
    }
  });

  it('rejects non-multipart and unsupported magic bytes', async () => {
    const db = freshDb();
    try {
      expect((await handleShareTarget(new Request('http://localhost:3000/api/ingest/share-target', { method: 'POST', body: '{}' }), { db })).status).toBe(400);
      const bad = new FormData();
      bad.append('files', new File([new Uint8Array([0, 1, 2])], 'bad.pdf'));
      const res = await handleShareTarget(request(bad, { accept: 'application/json' }), { db });
      expect(res.status).toBe(422);
      expect((await res.json()).results[0].reasons).toEqual(['unsupported_type']);
    } finally {
      db.close();
    }
  });
});
