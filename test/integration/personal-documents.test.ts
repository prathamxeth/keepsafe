// The Personal Document Vault end to end: upload, encryption at rest, list, reveal, download, the
// calendar feed, /api/ask and /llms.txt, on an in-memory database and a real temporary vault folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Database } from 'better-sqlite3';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const root = vi.hoisted(() => {
  const fsSync = require('node:fs') as typeof import('node:fs');
  const dir = fsSync.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'pt-docs-'));
  process.env.PAPERTRAIL_VAULT_DIR = require('node:path').join(dir, 'vault');
  return dir;
});

import { handleAsk } from '@/lib/api/ask';
import { handleScopedCalendar } from '@/lib/api/calendar';
import {
  handleCreateDocument,
  handleDocumentFile,
  handleListDocuments,
  handleRevealDocument,
  handleUnlock,
  handleVaultStatus,
  safeDownloadName,
} from '@/lib/api/documents';
import { handleLlmsTxt, LLMS_TXT } from '@/lib/api/llms';
import { encodePassphraseHeader } from '@/lib/documents/ask';
import { localStore, type SqlStore } from '@/lib/documents/store';
import { verhoeffCheckDigit } from '@/lib/extract/personalDoc';
import { unfold } from '@/lib/ics/fold';
import { ingestFile } from '@/lib/ingest/ingestFile';
import { freshDb } from '../helpers/db';
import { fixtureBytes } from '../helpers/fixtures';
import { buildPdf } from '../helpers/pdf';

const PASS = 'correct horse battery staple';
const aadhaarPayload = '23456789012';
const AADHAAR = aadhaarPayload + verhoeffCheckDigit(aadhaarPayload);
const PASSPORT_NO = 'L1234567';
const DOB = '17 May 1990';
const ADDRESS = '12 Residency Road, Pune';
const TODAY = '2025-01-01';
/** Whole days between two dates by plain epoch arithmetic, independent of lib/deadlines. */
const daysTo = (iso: string): number => Math.round((Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8)) - Date.UTC(2025, 0, 1)) / 86_400_000);

const PASSPORT_TEXT = `REPUBLIC OF INDIA
PASSPORT
Passport No: ${PASSPORT_NO}
Surname
VERMA
Given Names
ASHA
Date of Birth ${DOB}
Date of Issue 12 Apr 2021
Date of Expiry 11 Apr 2031
Address: ${ADDRESS}`;

let db: Database;
let store: SqlStore;
beforeEach(() => {
  db = freshDb();
  store = localStore(db);
});
afterEach(() => {
  db.close();
  fs.rmSync(process.env.PAPERTRAIL_VAULT_DIR!, { recursive: true, force: true });
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

/** Lines are PDF string literals, so none may hold a parenthesis. */
const pdf = (lines: string[]): Uint8Array => buildPdf(lines);
const passportBytes = (): Uint8Array => pdf(PASSPORT_TEXT.split('\n'));

function uploadRequest(fields: Record<string, string | File>, headers: Record<string, string> = {}): Request {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  return new Request('http://localhost/api/documents', { method: 'POST', body: form, headers });
}
const fileOf = (bytes: Uint8Array, name = 'passport.pdf'): File => new File([bytes as unknown as BlobPart], name, { type: 'application/pdf' });
const deps = (text: string | null = PASSPORT_TEXT) => ({ store, readText: async () => text });
const jsonPost = (url: string, body: unknown, headers: Record<string, string> = {}): Request =>
  new Request(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const listRequest = (pass?: string): Request =>
  new Request('http://localhost/api/documents', { headers: pass === undefined ? {} : { 'x-vault-passphrase': encodePassphraseHeader(pass) } });

async function upload(extra: Record<string, string> = {}, bytes: Uint8Array = passportBytes(), text: string | null = PASSPORT_TEXT, pass = PASS) {
  const res = await handleCreateDocument(uploadRequest({ file: fileOf(bytes), passphrase: pass, ...extra }), deps(text));
  return { res, body: (await res.json()) as Record<string, any> };
}

describe('POST /api/documents', () => {
  it('stores a passport: extracted fields in plaintext columns, everything sensitive encrypted', async () => {
    const { res, body } = await upload();
    expect(res.status).toBe(201);
    expect(body).toMatchObject({ status: 'created', id: 1, review_reasons: [] });
    expect(res.headers.get('cache-control')).toBe('no-store');

    const row = db.prepare('SELECT * FROM personal_documents WHERE id = 1').get() as Record<string, unknown>;
    expect(row).toMatchObject({
      doc_type: 'passport',
      title: 'Passport - ASHA VERMA',
      holder_name: 'ASHA VERMA',
      identifier_masked: 'XXXX4567',
      issued_on: '2021-04-12',
      expires_on: '2031-04-11',
      reminder_days_json: '[90,30,7]',
      needs_review: 0,
    });
    // No column of the stored row holds the ID number, the date of birth or the address.
    const everything = JSON.stringify(row);
    for (const secret of [PASSPORT_NO, 'L1234567', DOB, '1990', ADDRESS, 'Residency']) expect(everything, secret).not.toContain(secret);
    // The database cannot be made to hold an unmasked number in the masked column.
    expect(() => db.prepare('UPDATE personal_documents SET identifier_masked = ? WHERE id = 1').run('123456789012')).toThrow();
  });

  it('writes the file encrypted: no plaintext on disk, and the stored copy is not the receipt vault copy', async () => {
    const bytes = passportBytes();
    await upload({}, bytes);
    const { stored_path } = db.prepare('SELECT stored_path FROM personal_documents').get() as { stored_path: string };
    expect(stored_path.endsWith('.enc')).toBe(true);
    const onDisk = fs.readFileSync(stored_path);
    expect(onDisk.includes(Buffer.from('%PDF'))).toBe(false);
    expect(onDisk.includes(Buffer.from(PASSPORT_NO))).toBe(false);
    expect(onDisk.length).toBeGreaterThan(bytes.length);
    // Every file under the vault folder is ciphertext.
    for (const f of fs.readdirSync(process.env.PAPERTRAIL_VAULT_DIR!)) {
      expect(fs.readFileSync(path.join(process.env.PAPERTRAIL_VAULT_DIR!, f)).includes(Buffer.from('%PDF'))).toBe(false);
    }
  });

  it('keeps a document apart from a receipt with identical bytes, so no plaintext copy is left behind', async () => {
    const bytes = fixtureBytes('electronics-warranty');
    await ingestFile({ bytes, filename: 'r.txt', source: 'upload', db, deps: { vaultDir: process.env.PAPERTRAIL_VAULT_DIR, inboxDir: path.join(root, 'inbox') } });
    // A text file is not an accepted document type, so wrap the same content in a PDF for the document.
    const { body } = await upload({}, pdf(['Plain receipt text']), 'Plain receipt text');
    expect(body.status).toBe('needs_review');
    const stored = (db.prepare('SELECT stored_path FROM personal_documents').get() as { stored_path: string }).stored_path;
    const receiptPath = (db.prepare('SELECT stored_path FROM receipts').get() as { stored_path: string }).stored_path;
    expect(stored).not.toBe(receiptPath);
  });

  it('flags a file it cannot read, saves it anyway, and invents nothing', async () => {
    const { res, body } = await upload({}, passportBytes(), null);
    expect(res.status).toBe(201);
    expect(body.status).toBe('needs_review');
    expect(body.review_reasons).toEqual(['no_readable_text', 'unrecognized_document_type']);
    expect(db.prepare('SELECT doc_type, holder_name, identifier_masked, issued_on, expires_on, needs_review FROM personal_documents').get()).toEqual({
      doc_type: 'other', holder_name: null, identifier_masked: null, issued_on: null, expires_on: null, needs_review: 1,
    });
  });

  it('lets the person fill what could not be read, and then the matching review reasons clear', async () => {
    const { body } = await upload(
      { doc_type: 'passport', holder_name: 'Asha Verma', expires_on: '2031-04-11', issued_on: '2021-04-12', title: 'My passport', notes: 'renew at the PSK', reminder_days: '180, 60,14' },
      passportBytes(),
      null,
    );
    expect(body.review_reasons).toEqual(['no_readable_text']);
    expect(db.prepare('SELECT title, holder_name, expires_on, reminder_days_json FROM personal_documents').get()).toEqual({
      title: 'My passport', holder_name: 'Asha Verma', expires_on: '2031-04-11', reminder_days_json: '[180,60,14]',
    });
    const revealed = (await (await handleRevealDocument(jsonPost('http://localhost/api/documents/1', { passphrase: PASS }), '1', deps())).json()) as any;
    expect(revealed.details.notes).toBe('renew at the PSK');
  });

  it('treats the same file as a duplicate and stores nothing twice', async () => {
    await upload();
    const again = await upload();
    expect(again.res.status).toBe(200);
    expect(again.body).toEqual({ status: 'duplicate', id: 1 });
    expect((db.prepare('SELECT COUNT(*) AS n FROM personal_documents').get() as { n: number }).n).toBe(1);
    expect(fs.readdirSync(process.env.PAPERTRAIL_VAULT_DIR!)).toHaveLength(1);
  });

  it('refuses a different passphrase once one is set, and stores nothing', async () => {
    await upload();
    const { res, body } = await upload({}, pdf(['another file']), 'another file', 'a different passphrase');
    expect(res.status).toBe(401);
    expect(body).toEqual({ status: 'rejected', reason: 'wrong_passphrase' });
    expect((db.prepare('SELECT COUNT(*) AS n FROM personal_documents').get() as { n: number }).n).toBe(1);
    expect(fs.readdirSync(process.env.PAPERTRAIL_VAULT_DIR!)).toHaveLength(1);
  });

  it('rejects bad input without touching the vault', async () => {
    const cases: Array<[string, Record<string, string | File>, number, string?]> = [
      ['short passphrase', { file: fileOf(passportBytes()), passphrase: 'short' }, 400, 'invalid_passphrase'],
      ['empty file', { file: fileOf(new Uint8Array()), passphrase: PASS }, 422, 'empty_file'],
      ['not a pdf or image', { file: fileOf(new TextEncoder().encode('hello world')), passphrase: PASS }, 415, 'unsupported_type'],
      ['expiry before issue', { file: fileOf(passportBytes()), passphrase: PASS, issued_on: '2030-01-01', expires_on: '2029-01-01' }, 422, 'expires_before_issue'],
      ['empty-ish title is ignored, too-long title rejected', { file: fileOf(passportBytes()), passphrase: PASS, title: 'x'.repeat(201) }, 422, 'invalid_title'],
      ['too-long notes', { file: fileOf(passportBytes()), passphrase: PASS, notes: 'x'.repeat(2001) }, 422, 'invalid_notes'],
      ['title carrying the ID number', { file: fileOf(passportBytes()), passphrase: PASS, title: `Passport ${PASSPORT_NO}` }, 422, 'title_contains_identifier'],
      ['holder name carrying the ID number', { file: fileOf(passportBytes()), passphrase: PASS, holder_name: `L-1234-567` }, 422],
    ];
    for (const [name, fields, status, reason] of cases) {
      const res = await handleCreateDocument(uploadRequest(fields), deps());
      expect(res.status, name).toBe(status);
      if (reason !== undefined) expect(((await res.json()) as { reason: string }).reason, name).toBe(reason);
    }
    for (const [name, fields] of [
      ['unknown type', { file: fileOf(passportBytes()), passphrase: PASS, doc_type: 'visa' }],
      ['bad date', { file: fileOf(passportBytes()), passphrase: PASS, expires_on: '2031-02-30' }],
      ['bad reminders', { file: fileOf(passportBytes()), passphrase: PASS, reminder_days: '90,abc' }],
      ['duplicate reminders', { file: fileOf(passportBytes()), passphrase: PASS, reminder_days: '90,90' }],
      ['no file', { passphrase: PASS }],
      ['no passphrase', { file: fileOf(passportBytes()) }],
    ] as Array<[string, Record<string, string | File>]>) {
      expect((await handleCreateDocument(uploadRequest(fields), deps())).status, name).toBe(400);
    }
    expect((await handleCreateDocument(new Request('http://localhost/api/documents', { method: 'POST', body: '{}' }), deps())).status).toBe(400);
    expect((db.prepare('SELECT COUNT(*) AS n FROM personal_documents').get() as { n: number }).n).toBe(0);
    expect(fs.existsSync(process.env.PAPERTRAIL_VAULT_DIR!) ? fs.readdirSync(process.env.PAPERTRAIL_VAULT_DIR!) : []).toHaveLength(0);
  });

  it('refuses a cross-site browser POST before reading the body', async () => {
    const req = uploadRequest({ file: fileOf(passportBytes()), passphrase: PASS }, { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' });
    const res = await handleCreateDocument(req, deps());
    expect(res.status).toBe(403);
  });

  it('reads a document through the default text reader when none is injected', async () => {
    const res = await handleCreateDocument(uploadRequest({ file: fileOf(passportBytes()), passphrase: PASS }), { store });
    const body = (await res.json()) as { status: string };
    expect(res.status).toBe(201);
    expect(body.status).toBe('created');
    expect(db.prepare('SELECT doc_type, expires_on FROM personal_documents').get()).toEqual({ doc_type: 'passport', expires_on: '2031-04-11' });
  });
});

describe('Aadhaar', () => {
  const text = `Government of India\nUnique Identification Authority of India\nName: Asha Verma\nDOB: 17/05/1990\n${AADHAAR.slice(0, 4)} ${AADHAAR.slice(4, 8)} ${AADHAAR.slice(8)}`;

  it('masks all but the last four digits and keeps the full number out of every plaintext column', async () => {
    const { body } = await upload({}, pdf(['Aadhaar card']), text);
    expect(body.status).toBe('created'); // no expiry is expected for Aadhaar
    const row = db.prepare('SELECT * FROM personal_documents').get() as Record<string, unknown>;
    expect(row.identifier_masked).toBe(`XXXX XXXX ${AADHAAR.slice(8)}`);
    expect(JSON.stringify(row)).not.toContain(AADHAAR.slice(0, 8));
    const revealed = (await (await handleRevealDocument(jsonPost('http://localhost/api/documents/1', { passphrase: PASS }), '1', deps())).json()) as any;
    expect(revealed.details).toMatchObject({ identifier: AADHAAR, identifier_valid: true, dob: '1990-05-17' });
  });
});

describe('unlock, list, reveal, download', () => {
  it('reports whether a passphrase exists, and unlocks with it', async () => {
    expect(await (await handleVaultStatus(deps())).json()).toEqual({ initialized: false });
    const empty = await handleUnlock(jsonPost('http://localhost/api/documents/unlock', { passphrase: PASS }), deps());
    expect(await empty.json()).toEqual({ status: 'unlocked', initialized: false });
    await upload();
    expect(await (await handleVaultStatus(deps())).json()).toEqual({ initialized: true });
    const ok = await handleUnlock(jsonPost('http://localhost/api/documents/unlock', { passphrase: PASS }), deps());
    expect(await ok.json()).toEqual({ status: 'unlocked', initialized: true });
    const bad = await handleUnlock(jsonPost('http://localhost/api/documents/unlock', { passphrase: 'not the passphrase' }), deps());
    expect(bad.status).toBe(401);
    expect(await bad.json()).toEqual({ error: 'wrong_passphrase' });
    expect((await handleUnlock(jsonPost('http://localhost/api/documents/unlock', { passphrase: 'short' }), deps())).status).toBe(400);
    expect((await handleUnlock(jsonPost('http://localhost/api/documents/unlock', { nope: 1 }), deps())).status).toBe(400);
    expect((await handleUnlock(new Request('http://localhost/api/documents/unlock', { method: 'POST', body: 'x' }), deps())).status).toBe(400);
    expect((await handleUnlock(jsonPost('http://localhost/api/documents/unlock', { passphrase: PASS }, { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' }), deps())).status).toBe(403);
  });

  it('lists summaries only when unlocked, and the list never carries an ID number', async () => {
    await upload();
    expect((await handleListDocuments(listRequest(), deps())).status).toBe(401);
    const wrong = await handleListDocuments(listRequest('not the passphrase'), deps());
    expect(wrong.status).toBe(401);
    expect(await wrong.json()).toEqual({ error: 'wrong_passphrase' });
    expect((await handleListDocuments(listRequest('short'), deps())).status).toBe(400);
    const res = await handleListDocuments(listRequest(PASS), deps());
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text).documents).toEqual([
      expect.objectContaining({ id: 1, doc_type: 'passport', title: 'Passport - ASHA VERMA', identifier_masked: 'XXXX4567', expires_on: '2031-04-11', reminder_days: [90, 30, 7], needs_review: false }),
    ]);
    for (const secret of [PASSPORT_NO, DOB, ADDRESS, 'encrypted_metadata', '"iv"', 'stored_path', 'sha256']) expect(text, secret).not.toContain(secret);
  });

  it('lists nothing, and says so, for a vault with no documents', async () => {
    const res = await handleListDocuments(listRequest(PASS), deps());
    expect(await res.json()).toEqual({ initialized: false, documents: [] });
  });

  it('reveals the decrypted details only to the right passphrase', async () => {
    await upload();
    const url = 'http://localhost/api/documents/1';
    const ok = await handleRevealDocument(jsonPost(url, { passphrase: PASS }), '1', deps());
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({
      document: { id: 1, doc_type: 'passport' },
      details: { identifier: PASSPORT_NO, identifier_valid: true, dob: '1990-05-17', address: ADDRESS, filename: 'passport.pdf', mime: 'application/pdf', review_reasons: [] },
    });
    expect((await handleRevealDocument(jsonPost(url, { passphrase: 'not the passphrase' }), '1', deps())).status).toBe(401);
    expect((await handleRevealDocument(jsonPost(url, { passphrase: 'short' }), '1', deps())).status).toBe(400);
    expect((await handleRevealDocument(jsonPost('http://localhost/api/documents/2', { passphrase: PASS }), '2', deps())).status).toBe(404);
    for (const bad of ['0', '01', 'abc', '-1', '1.5', '99999999999999999']) expect((await handleRevealDocument(jsonPost(url, { passphrase: PASS }), bad, deps())).status, bad).toBe(400);
    expect((await handleRevealDocument(jsonPost(url, { extra: 1 }), '1', deps())).status).toBe(400);
    expect((await handleRevealDocument(jsonPost(url, { passphrase: PASS }, { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' }), '1', deps())).status).toBe(403);
  });

  it('downloads the exact original bytes after decrypting', async () => {
    const bytes = passportBytes();
    await upload({}, bytes);
    const url = 'http://localhost/api/documents/1/file';
    const res = await handleDocumentFile(jsonPost(url, { passphrase: PASS }), '1', deps());
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="passport.pdf"');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await res.arrayBuffer()).equals(Buffer.from(bytes))).toBe(true);
    expect((await handleDocumentFile(jsonPost(url, { passphrase: 'not the passphrase' }), '1', deps())).status).toBe(401);
    expect((await handleDocumentFile(jsonPost(url, { passphrase: 'short' }), '1', deps())).status).toBe(400);
    expect((await handleDocumentFile(jsonPost(url, { passphrase: PASS }), '5', deps())).status).toBe(404);
    expect((await handleDocumentFile(jsonPost(url, { passphrase: PASS }), 'x', deps())).status).toBe(400);
    expect((await handleDocumentFile(jsonPost(url, { nope: 1 }), '1', deps())).status).toBe(400);
    expect((await handleDocumentFile(jsonPost(url, { passphrase: PASS }, { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' }), '1', deps())).status).toBe(403);
  });

  it('reports a missing stored file, and detects a stored file that was altered', async () => {
    await upload();
    const { stored_path } = db.prepare('SELECT stored_path FROM personal_documents').get() as { stored_path: string };
    const original = fs.readFileSync(stored_path);
    const damaged = Buffer.from(original);
    damaged[damaged.length - 1] ^= 1;
    fs.writeFileSync(stored_path, damaged);
    const url = 'http://localhost/api/documents/1/file';
    expect((await handleDocumentFile(jsonPost(url, { passphrase: PASS }), '1', deps())).status).toBe(401);
    fs.rmSync(stored_path);
    const gone = await handleDocumentFile(jsonPost(url, { passphrase: PASS }), '1', deps());
    expect(gone.status).toBe(404);
    expect(await gone.json()).toEqual({ error: 'file_missing' });
  });

  it('sanitizes a download name', () => {
    expect(safeDownloadName('my passport (1).pdf')).toBe('my passport _1_.pdf');
    expect(safeDownloadName('../../etc/passwd')).toBe('_.._etc_passwd');
    expect(safeDownloadName('"; rm -rf')).toBe('__ rm -rf');
    expect(safeDownloadName('...')).toBe('document');
    expect(safeDownloadName('')).toBe('document');
    expect(safeDownloadName('x'.repeat(300))).toHaveLength(100);
  });
});

describe('GET /api/calendar.ics?scope=', () => {
  const get = (query: string, extra = {}) => handleScopedCalendar(new Request(`http://localhost/api/calendar.ics${query}`), { db, store, today: () => TODAY, ...extra });

  it('keeps the default scope exactly as it was: receipts only, so a document never appears', async () => {
    await upload();
    expect((await get('')).status).toBe(404); // no receipts, so nothing, as before
    expect((await get('?scope=receipts')).status).toBe(404);
  });

  it('writes a document event with VALARMs at 90, 30 and 7 days before expiry', async () => {
    await upload();
    const res = await get('?scope=documents');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/calendar; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="papertrail-documents.ics"');
    const ics = unfold(await res.text());
    expect(ics).toContain('UID:document-1-expiry@papertrail.local');
    expect(ics).toContain('DTSTART;VALUE=DATE:20310411');
    expect(ics).toContain('SUMMARY:Passport expires (XXXX4567)');
    expect([...ics.matchAll(/TRIGGER:(-P\d+D)/g)].map((m) => m[1])).toEqual(['-P90D', '-P30D', '-P7D']);
    expect([...ics.matchAll(/DESCRIPTION:(Passport expires in \d+ days)/g)].map((m) => m[1])).toEqual(['Passport expires in 90 days', 'Passport expires in 30 days', 'Passport expires in 7 days']);
  });

  it('keeps the ID number, the holder, the title, the date of birth and the address out of the feed', async () => {
    await upload();
    const ics = await (await get('?scope=documents')).text();
    for (const secret of [PASSPORT_NO, 'ASHA', 'VERMA', 'Passport -', DOB, ADDRESS, 'Residency']) expect(ics, secret).not.toContain(secret);
  });

  it('honours a custom reminder schedule, and alarm=none removes every alarm', async () => {
    await upload({ reminder_days: '14,180' });
    const ics = unfold(await (await get('?scope=documents')).text());
    expect([...ics.matchAll(/TRIGGER:(-P\d+D)/g)].map((m) => m[1])).toEqual(['-P180D', '-P14D']);
    const none = unfold(await (await get('?scope=documents&alarm=none')).text());
    expect(none).not.toContain('VALARM');
    expect(none).toContain('UID:document-1-expiry');
  });

  it('merges receipts and documents by date for scope=all', async () => {
    await ingestFile({ bytes: fixtureBytes('electronics-warranty'), filename: 'r.txt', source: 'upload', db, deps: { vaultDir: path.join(root, 'rv'), inboxDir: path.join(root, 'inbox') } });
    await upload();
    await upload({ expires_on: '2025-06-01' }, pdf(['second']), 'second');
    const res = await get('?scope=all&from=2024-01-01');
    expect(res.status).toBe(200);
    const uids = unfold(await res.text()).split('\r\n').filter((l) => l.startsWith('UID:')).map((l) => l.slice(4, -'@papertrail.local'.length));
    // The receipt has a return deadline and a warranty expiry. Everything is in date order.
    expect(uids).toEqual(['receipt-1-return', 'receipt-1-warranty', 'document-2-expiry', 'document-1-expiry']);
    // The receipt's own single alarm is unchanged by the document schedule.
    expect(unfold(await (await get('?scope=all&from=2024-01-01')).text())).toContain('TRIGGER:-P3D');
    const receiptsOnly = await (await get('?scope=receipts&from=2024-01-01')).text();
    expect(receiptsOnly).not.toContain('document-');
  });

  it('skips documents that have already expired or have no expiry date, and 404s when none remain', async () => {
    await upload({ expires_on: '2024-06-01', doc_type: 'passport' });
    await upload({}, pdf(['no expiry']), null);
    const res = await get('?scope=documents');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'no_deadline' });
    expect((await get('?scope=documents&from=2024-01-01')).status).toBe(200);
  });

  it('rejects an unknown scope and bad parameters', async () => {
    for (const q of ['?scope=everything', '?scope=', '?scope=documents&alarm=61', '?scope=documents&kind=x', '?scope=all&from=2024-13-01']) {
      expect((await get(q)).status, q).toBe(400);
    }
  });
});

describe('POST /api/ask about personal documents', () => {
  const ask = (question: string, pass?: string) =>
    handleAsk(
      new Request('http://localhost/api/ask', { method: 'POST', body: JSON.stringify({ question }), headers: pass === undefined ? {} : { 'x-vault-passphrase': encodePassphraseHeader(pass) } }),
      { db, store, today: () => TODAY },
    );

  it('says the vault is locked without a passphrase, and does not say whether any document exists', async () => {
    const before = (await (await ask('When does my passport expire?')).json()) as any;
    await upload();
    const after = (await (await ask('When does my passport expire?')).json()) as any;
    expect(after).toEqual(before);
    expect(after.status).toBe('not_found');
    expect(after.answer).toContain('locked');
    expect(after.citations).toEqual([]);
    expect(after.documents ?? []).toEqual([]);
  });

  it('answers with the type and expiry date only when unlocked, and never with an ID number', async () => {
    await upload();
    const res = await ask('When does my passport expire?', PASS);
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text);
    expect(body.status).toBe('answered');
    expect(body.phrasing).toBe('template');
    expect(body.answer).toBe(`Passport #1 expires on 2031-04-11, in ${daysTo('2031-04-11')} days.`);
    expect(daysTo('2031-04-11')).toBe(2291);
    expect(body.documents).toEqual([{ kind: 'document', document_id: 1, doc_type: 'passport', label: 'Passport', expires_on: '2031-04-11', days_left: daysTo('2031-04-11'), needs_review: false }]);
    for (const secret of [PASSPORT_NO, '4567', 'XXXX', 'ASHA', 'VERMA', DOB, ADDRESS]) expect(text, secret).not.toContain(secret);
  });

  it('is never reworded by a language model, so a phraser is never shown a document', async () => {
    await upload();
    let called = false;
    const res = await handleAsk(
      new Request('http://localhost/api/ask', { method: 'POST', body: JSON.stringify({ question: 'When does my passport expire?' }), headers: { 'x-vault-passphrase': encodePassphraseHeader(PASS) } }),
      { db, store, today: () => TODAY, phraser: async () => ((called = true), 'leaked'), env: { PAPERTRAIL_LLM: 'on' } },
    );
    expect(called).toBe(false);
    expect(((await res.json()) as any).phrasing).toBe('template');
  });

  it('says so for a wrong passphrase, an empty vault, and a type that is not stored', async () => {
    expect(((await (await ask('when does my passport expire', 'any passphrase here')).json()) as any).answer).toContain('no personal documents');
    await upload();
    expect(((await (await ask('When does my passport expire?', 'not the passphrase')).json()) as any).answer).toContain('did not unlock');
    const none = (await (await ask('When does my aadhaar expire?', PASS)).json()) as any;
    expect(none).toMatchObject({ status: 'not_found', citations: [] });
    expect(none.answer).toBe('No Aadhaar is stored in the Personal Vault.');
  });

  it('lists every document for a general question, and words expired and missing dates plainly', async () => {
    await upload();
    await upload({ expires_on: '2024-12-25', doc_type: 'insurance' }, pdf(['policy']), 'Insurance Policy No: AB12345');
    await upload({}, pdf(['aadhaar']), `Aadhaar\nName: Asha Verma\n${AADHAAR}`);
    const body = (await (await ask('Which of my documents are about to expire?', PASS)).json()) as any;
    expect(body.answer).toContain('You have 3 matching documents.');
    expect(body.answer).toContain('Passport #1 expires on 2031-04-11');
    expect(body.answer).toContain('Insurance policy #2 expired on 2024-12-25, 7 days ago.');
    expect(body.answer).toContain('Aadhaar #3 has no expiry date stored.');
    expect(body.documents.map((d: any) => d.days_left)).toEqual([daysTo('2031-04-11'), -7, null]);
  });

  it('words today, tomorrow-style singular days, and review flags', async () => {
    await upload({ expires_on: TODAY, doc_type: 'passport' }, pdf(['a']), null);
    const today = (await (await ask('does my passport expire', PASS)).json()) as any;
    expect(today.answer).toContain('expires today (2025-01-01)');
    expect(today.answer).toContain('It needs review.');
    await upload({ expires_on: '2025-01-02', doc_type: 'driving_license' }, pdf(['b']), null);
    expect(((await (await ask('when does my driving licence expire', PASS)).json()) as any).answer).toContain('in 1 day.');
  });

  it('leaves receipt questions alone, including ones that mention insurance or certificates', async () => {
    await ingestFile({ bytes: fixtureBytes('electronics-warranty'), filename: 'r.txt', source: 'upload', db, deps: { vaultDir: path.join(root, 'rv2'), inboxDir: path.join(root, 'inbox') } });
    const warranty = (await (await ask('When does my headphones warranty expire?')).json()) as any;
    expect(warranty.status).toBe('answered');
    expect(warranty.citations[0].field).toBe('warranty_expires_on');
    expect(warranty.documents).toBeUndefined();
    // Insurance is also a receipt word, so without access the question is answered from receipts.
    const insurance = (await (await ask('Does my insurance warranty expire?')).json()) as any;
    expect(insurance.documents).toBeUndefined();
    expect((await (await ask('Total spent on my passport photos receipt')).json() as any).documents).toBeUndefined();
  });

  it('answers insurance and certificate questions from documents once unlocked and one exists', async () => {
    await upload({ expires_on: '2026-03-31', doc_type: 'insurance', holder_name: 'Asha Verma' }, pdf(['p']), 'Insurance\nPolicy Number: SH998877');
    const body = (await (await ask('when does my insurance expire', PASS)).json()) as any;
    expect(body.answer).toBe(`Insurance policy #1 expires on 2026-03-31, in ${daysTo('2026-03-31')} days.`);
    expect(daysTo('2026-03-31')).toBe(454);
    // Unlocked, but nothing of that type: fall through to receipts rather than claim a gap.
    const cert = (await (await ask('when does my certificate expire', PASS)).json()) as any;
    expect(cert.documents).toBeUndefined();
  });

  it('ignores a malformed passphrase header', async () => {
    await upload();
    const res = await handleAsk(
      new Request('http://localhost/api/ask', { method: 'POST', body: JSON.stringify({ question: 'when does my passport expire' }), headers: { 'x-vault-passphrase': '%%%not-base64%%%' } }),
      { db, store, today: () => TODAY },
    );
    expect(((await res.json()) as any).answer).toContain('locked');
  });
});

describe('GET /llms.txt', () => {
  it('describes the Personal Vault and promises no ID number, and contains none', async () => {
    const body = await handleLlmsTxt().text();
    expect(body).toBe(LLMS_TXT);
    for (const needle of ['/api/documents', 'scope=all|receipts|documents', 'X-Vault-Passphrase', 'never']) expect(body, needle).toContain(needle);
    // No ID-number-shaped value anywhere in the document: twelve digits, a PAN, or a passport number.
    expect(body).not.toMatch(/\b\d{12}\b|\b[A-Z]{5}\d{4}[A-Z]\b|\b[A-Z]\d{7}\b/);
  });
});

describe('migration 0003', () => {
  it('creates the table with the specified columns at user_version 3', () => {
    expect(db.pragma('user_version', { simple: true })).toBe(3);
    const columns = (db.prepare('PRAGMA table_info(personal_documents)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(columns).toEqual([
      'id', 'doc_type', 'title', 'holder_name', 'identifier_masked', 'encrypted_metadata', 'iv', 'issued_on', 'expires_on',
      'reminder_days_json', 'stored_path', 'sha256', 'needs_review', 'created_at',
    ]);
  });

  it('is byte-identical to the D1 migration, so both runtimes share one schema', () => {
    expect(fs.readFileSync('migrations/d1/0004_personal_docs.sql', 'utf8')).toBe(fs.readFileSync('lib/db/migrations/0003_personal_docs.sql', 'utf8'));
  });

  it('rejects a bad type, a bad date, and an unmasked identifier at the database', () => {
    const insert = (over: Record<string, unknown>) => {
      const row = { doc_type: 'passport', title: 't', identifier_masked: 'XXXX4567', encrypted_metadata: '{}', iv: 'x', issued_on: null, expires_on: '2030-01-01', stored_path: 'p', sha256: 'a'.repeat(64), ...over };
      return db.prepare('INSERT INTO personal_documents (doc_type,title,identifier_masked,encrypted_metadata,iv,issued_on,expires_on,stored_path,sha256) VALUES (@doc_type,@title,@identifier_masked,@encrypted_metadata,@iv,@issued_on,@expires_on,@stored_path,@sha256)').run(row);
    };
    expect(() => insert({})).not.toThrow();
    expect(() => insert({ sha256: 'b'.repeat(64), doc_type: 'visa' })).toThrow();
    expect(() => insert({ sha256: 'c'.repeat(64), expires_on: '2030-02-30' })).toThrow();
    expect(() => insert({ sha256: 'd'.repeat(64), identifier_masked: '123456789012' })).toThrow();
    expect(() => insert({ sha256: 'e'.repeat(64), encrypted_metadata: 'not json' })).toThrow();
    expect(() => insert({ sha256: 'a'.repeat(64) })).toThrow(); // duplicate file
    expect((db.prepare('SELECT reminder_days_json FROM personal_documents').get() as { reminder_days_json: string }).reminder_days_json).toBe('[90,30,7]');
  });
});
