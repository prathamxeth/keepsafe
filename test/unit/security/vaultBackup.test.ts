// Vault backup and restore on a real database. The local SQLite path and the Cloudflare D1 path run
// the same code: the D1 case uses a better-sqlite3 shim that applies the real migrations/d1 files.
// Covers round-trip fidelity, rejection of damaged or foreign files, idempotent restores, the passphrase
// checks, and the rule that neither the Vault Password nor a Gemini API key reaches the file.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Sqlite from 'better-sqlite3';
import type { Database } from 'better-sqlite3';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const root = vi.hoisted(() => {
  const fsSync = require('node:fs') as typeof import('node:fs');
  const pathModule = require('node:path') as typeof import('node:path');
  const osModule = require('node:os') as typeof import('node:os');
  const dir = fsSync.mkdtempSync(pathModule.join(osModule.tmpdir(), 'pt-backup-'));
  process.env.PAPERTRAIL_VAULT_DIR = pathModule.join(dir, 'vault');
  return dir;
});

// The Cloudflare adapter is replaced by whichever D1 shim a test selects.
let d1Env: { DB: unknown } | undefined;
vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: async () => ({ env: d1Env }) }));

import { handleCreateEncryptedDocument } from '@/lib/api/documents';
import { handleExportVaultBackup, handleImportVaultBackup } from '@/lib/api/vaultBackup';
import { checkSafePassphrase, buildSafeBackup, restoreSafeBackup } from '@/lib/documents/backup';
import { encodePassphraseHeader } from '@/lib/documents/passphraseHeader';
import { type PublicVaultEnvelope } from '@/lib/documents/types';
import { createDocument, readDocumentFile } from '@/lib/documents/service';
import { d1Store, localStore, type SqlStore } from '@/lib/documents/store';
import type { D1Database } from '@/lib/db/driver';
import { BackupFormatError, type BackupContent, parseBackup, sealBackup } from '@/lib/security/vaultBackup';
import {
  createVaultEnvelope,
  decryptPayload,
  encryptPayload,
  fromBase64,
  toBase64,
  verifyAndUnwrapEnvelope,
} from '@/lib/security/vaultCrypto';
import { freshDb } from '../../helpers/db';
import { buildPdf } from '../../helpers/pdf';

const PASS = 'correct horse battery staple';
const OTHER_PASS = 'a different passphrase entirely';
const API_KEY = 'AIzaSyBackupTestKey0000000000000000001';
const NOW = '2026-03-14T10:00:00.000Z';
const BROWSER_AAD = new TextEncoder().encode(JSON.stringify({ vaultId: 'default', purpose: 'document' }));

const passportText = (number: string): string =>
  `REPUBLIC OF INDIA\nPASSPORT\nPassport No: ${number}\nSurname\nVERMA\nGiven Names\nASHA\nDate of Birth 17 May 1990\nDate of Issue 12 Apr 2021\nDate of Expiry 11 Apr 2031\nAddress: 12 Residency Road, Pune`;
const passportPdf = (number: string): Uint8Array => buildPdf(passportText(number).split('\n'));

interface Fixture {
  db: Database;
  store: SqlStore;
  dek: CryptoKey;
  envelope: PublicVaultEnvelope;
  passportId: number;
  passport2Id: number;
  browserId: number;
  receiptA: number;
  receiptB: number;
}

const vaultDir = (): string => process.env.PAPERTRAIL_VAULT_DIR as string;

async function addPassport(store: SqlStore, number: string, passphrase = PASS): Promise<number> {
  const result = await createDocument(store, {
    bytes: passportPdf(number),
    filename: `passport-${number}.pdf`,
    passphrase,
    text: passportText(number),
  });
  if (result.status === 'rejected') throw new Error(`passport rejected: ${result.reason}`);
  return result.id;
}

/** A document encrypted in the browser: the server stores only the ciphertext and its IV. */
async function addBrowserDocument(store: SqlStore, dek: CryptoKey, label: string): Promise<number> {
  const sealed = await encryptPayload(dek, new TextEncoder().encode(JSON.stringify({ label, note: 'gym card' })), BROWSER_AAD);
  const response = await handleCreateEncryptedDocument(
    new Request('http://localhost/api/documents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        vault_id: 'default',
        country_code: 'IN',
        doc_type: 'other',
        title: label,
        holder_profile: 'Self',
        holder_name: null,
        identifier_masked: '[REDACTED]',
        encrypted_payload: toBase64(sealed.ciphertext),
        iv: toBase64(sealed.iv),
        mime_type: 'application/pdf',
        issued_on: null,
        expires_on: '2030-01-01',
        reminder_days: [30],
        needs_review: false,
        review_reasons: [],
      }),
    }),
    { store },
  );
  const body = (await response.json()) as { id?: number };
  if (response.status !== 201 || body.id === undefined) throw new Error(`browser document rejected: ${response.status}`);
  return body.id;
}

function storeEnvelope(db: Database, envelope: PublicVaultEnvelope): void {
  db.prepare(
    `INSERT INTO vault_envelopes (vault_id, crypto_version, kdf, iterations, salt_b64, wrap_iv_b64, wrapped_dek_b64, canary_iv_b64, canary_b64, created_at, updated_at)
     VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    envelope.vaultId,
    envelope.kdf,
    envelope.iterations,
    envelope.saltB64,
    envelope.wrapIvB64,
    envelope.wrappedDekB64,
    envelope.canaryIvB64,
    envelope.canaryB64,
    envelope.createdAt,
    envelope.updatedAt,
  );
}

function readEnvelope(db: Database): PublicVaultEnvelope {
  const row = db.prepare('SELECT * FROM vault_envelopes').get() as {
    vault_id: string;
    salt_b64: string;
    wrap_iv_b64: string;
    wrapped_dek_b64: string;
    canary_iv_b64: string;
    canary_b64: string;
    created_at: string;
    updated_at: string;
  };
  return {
    vaultId: row.vault_id,
    cryptoVersion: 1,
    kdf: 'PBKDF2-HMAC-SHA256',
    iterations: 600_000,
    saltB64: row.salt_b64,
    wrapIvB64: row.wrap_iv_b64,
    wrappedDekB64: row.wrapped_dek_b64,
    canaryIvB64: row.canary_iv_b64,
    canaryB64: row.canary_b64,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** A receipt with one line item and a return-window alert. `relatedTo` adds a price-hike alert. */
function addReceipt(db: Database, name: string, options: { merchant: string; relatedTo?: number }): number {
  const sha = crypto.createHash('sha256').update(name).digest('hex');
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO receipts (file_sha256, original_filename, stored_path, mime_type, source, merchant, merchant_key,
         purchase_date, currency, minor_unit_exponent, tax_minor, tip_minor, total_minor, balance_delta_minor,
         return_window_days, return_window_is_estimated, return_deadline, extraction_method, confidence, needs_review,
         review_reasons, created_at)
       VALUES (?, ?, ?, 'text/plain', 'upload', ?, ?, '2025-03-02', 'INR', 2, 0, 0, 1000, 0, 30, 1, '2025-04-01',
         'deterministic', 90, 0, '[]', ?)`,
    )
    .run(sha, `${name}.txt`, `data/vault/${sha}.txt`, options.merchant, options.merchant.toLowerCase().replace(/\s/g, ''), NOW);
  const id = Number(lastInsertRowid);
  db.prepare("INSERT INTO line_items (receipt_id, position, description, quantity, amount_minor) VALUES (?, 0, 'Filter coffee', 1, 1000)").run(id);
  db.prepare("INSERT INTO alerts (receipt_id, type, message, due_on, severity) VALUES (?, 'return_window', 'Return window ends 2025-04-01', '2025-04-01', 'info')").run(id);
  if (options.relatedTo !== undefined) {
    db.prepare(
      "INSERT INTO alerts (receipt_id, type, message, delta_minor, related_receipt_id, severity) VALUES (?, 'price_hike', 'Price rose by 2.00', 200, ?, 'warning')",
    ).run(id, options.relatedTo);
  }
  return id;
}

async function buildSourceSafe(): Promise<Fixture> {
  const db = freshDb();
  const store = localStore(db);
  const passportId = await addPassport(store, 'L1234567');
  const passport2Id = await addPassport(store, 'M7654321');
  const created = await createVaultEnvelope(PASS, 'default', NOW);
  storeEnvelope(db, created.envelope);
  const browserId = await addBrowserDocument(store, created.dek, 'Gym membership card');
  const receiptA = addReceipt(db, 'cafe-march', { merchant: 'Corner Cafe' });
  const receiptB = addReceipt(db, 'shop-march', { merchant: 'Book Shop', relatedTo: receiptA });
  return { db, store, dek: created.dek, envelope: created.envelope, passportId, passport2Id, browserId, receiptA, receiptB };
}

const opened: Database[] = [];
function freshTarget(): { db: Database; store: SqlStore } {
  const db = freshDb();
  opened.push(db);
  return { db, store: localStore(db) };
}

function exportWith(store: SqlStore, passphrase: string | null = PASS): Promise<Response> {
  const headers: Record<string, string> = passphrase === null ? {} : { 'x-vault-passphrase': encodePassphraseHeader(passphrase) };
  return handleExportVaultBackup(new Request('http://localhost/api/vault/backup', { headers }), { store });
}

function restoreInto(store: SqlStore, text: string, passphrase: string | null = PASS): Promise<Response> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...(passphrase === null ? {} : { 'x-vault-passphrase': encodePassphraseHeader(passphrase) }),
  };
  return handleImportVaultBackup(new Request('http://localhost/api/vault/backup', { method: 'POST', headers, body: text }), { store });
}

function counts(db: Database): Record<string, number> {
  const n = (sql: string): number => (db.prepare(sql).get() as { n: number }).n;
  return {
    documents: n('SELECT COUNT(*) AS n FROM personal_documents'),
    receipts: n('SELECT COUNT(*) AS n FROM receipts'),
    line_items: n('SELECT COUNT(*) AS n FROM line_items'),
    alerts: n('SELECT COUNT(*) AS n FROM alerts'),
    envelopes: n('SELECT COUNT(*) AS n FROM vault_envelopes'),
  };
}

/** Every object key in a parsed file, at any depth. */
function keysOf(value: unknown, found: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) keysOf(item, found);
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, child] of Object.entries(value)) {
      found.push(key);
      keysOf(child, found);
    }
  }
  return found;
}

/** A backup's content without the parts that legitimately differ between two exports. */
function comparable(archive: Record<string, unknown>): Record<string, unknown> {
  const { integrity: _integrity, created_at: _createdAt, ...rest } = archive;
  return rest;
}

function emptyContent(): BackupContent {
  return { format: 'keepsafe-backup', version: 1, created_at: NOW, vault: { envelope: null }, documents: [], receipts: [] };
}

function sqliteWithD1Schema(): Database {
  const db = new Sqlite(':memory:');
  db.pragma('foreign_keys = ON');
  const dir = path.join(process.cwd(), 'migrations', 'd1');
  for (const file of fs.readdirSync(dir).sort()) db.exec(fs.readFileSync(path.join(dir, file), 'utf8'));
  return db;
}

/** The slice of the D1 API this code uses, backed by better-sqlite3. */
function d1Shim(db: Database) {
  return {
    prepare(sql: string) {
      let params: unknown[] = [];
      const statement = {
        bind(...values: unknown[]) {
          params = values.map((value) => (value instanceof ArrayBuffer ? Buffer.from(value) : value));
          return statement;
        },
        async all<T>() {
          return { results: db.prepare(sql).all(...params) as T[] };
        },
        async first<T>() {
          return (db.prepare(sql).get(...params) as T | undefined) ?? null;
        },
        async run() {
          const result = db.prepare(sql).run(...params);
          return { success: true, meta: { last_row_id: Number(result.lastInsertRowid), changes: result.changes } };
        },
      };
      return statement;
    },
  };
}

let source: Fixture;
let sourceText: string;

beforeAll(async () => {
  source = await buildSourceSafe();
  sourceText = await (await exportWith(source.store)).text();
});

afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});

afterAll(() => {
  source.db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('backup file format', () => {
  it('seals content with an integrity digest and reads the same content back', async () => {
    const content = emptyContent();
    const archive = await parseBackup(await sealBackup(content));
    expect(archive.integrity.algorithm).toBe('SHA-256');
    const { integrity: _integrity, ...rest } = archive;
    expect(rest).toEqual(content);
  });

  it('tells apart a file that is not a backup, a newer version, and a changed file', async () => {
    await expect(parseBackup('{"hello":"world"}')).rejects.toMatchObject({ code: 'not_backup' });
    await expect(parseBackup('not json at all')).rejects.toMatchObject({ code: 'not_backup' });
    const text = await sealBackup(emptyContent());
    await expect(parseBackup(text.replace('"version": 1', '"version": 2'))).rejects.toMatchObject({ code: 'unsupported_version' });
    await expect(parseBackup(text.replace(NOW, '2026-03-15T10:00:00.000Z'))).rejects.toMatchObject({ code: 'damaged' });
  });

  it('refuses a file over the size limit before reading it', async () => {
    const text = await sealBackup(emptyContent());
    await expect(parseBackup(text, { maxCharacters: 10 })).rejects.toBeInstanceOf(BackupFormatError);
    await expect(parseBackup(text, { maxCharacters: 10 })).rejects.toMatchObject({ code: 'too_large' });
  });

  it('rejects structural damage even when the digest is recomputed to match it', async () => {
    const { integrity: _integrity, ...content } = JSON.parse(sourceText) as Record<string, any>;
    const mutations: Array<[string, (copy: Record<string, any>) => void]> = [
      ['an unknown top-level field', (copy) => { copy.api_key = API_KEY; }],
      ['an unknown document type', (copy) => { copy.documents[0].doc_type = 'library_card'; }],
      ['an unknown holder profile', (copy) => { copy.documents[0].holder_profile = 'Stranger'; }],
      ['an identifier that shows a full number', (copy) => { copy.documents[0].identifier_masked = '12345678'; }],
      ['an IV of the wrong length', (copy) => { copy.documents[0].iv = 'AAAA'; }],
      ['ciphertext that is not base64', (copy) => { copy.documents[0].ciphertext_b64 = '!!!!'; }],
      ['two documents with one ID', (copy) => { copy.documents[1].id = copy.documents[0].id; }],
      ['two documents with one file', (copy) => { copy.documents[1].sha256 = copy.documents[0].sha256; }],
      ['an alert that points at a missing receipt', (copy) => { copy.receipts[1].alerts[0].related_receipt_id = 999; }],
      ['a missing receipts list', (copy) => { delete copy.receipts; }],
      ['a key record missing a field', (copy) => { delete copy.vault.envelope.salt_b64; }],
    ];
    for (const [label, mutate] of mutations) {
      const copy = structuredClone(content) as Record<string, any>;
      mutate(copy);
      await expect(parseBackup(await sealBackup(copy as BackupContent)), label).rejects.toMatchObject({ code: 'damaged' });
    }
  });
});

describe('export', () => {
  it('exports every document with its encrypted file, and the receipts with their items and alerts', async () => {
    const archive = JSON.parse(sourceText) as Record<string, any>;
    expect(archive).toMatchObject({ format: 'keepsafe-backup', version: 1 });
    expect(archive.documents.map((doc: Record<string, unknown>) => doc.ciphertext_kind).sort()).toEqual(['file', 'file', 'payload']);
    expect(archive.vault.envelope).toMatchObject({ vault_id: 'default', crypto_version: 1, kdf: 'PBKDF2-HMAC-SHA256', iterations: 600000 });
    expect(archive.receipts.map((receipt: Record<string, unknown>) => receipt.merchant)).toEqual(['Corner Cafe', 'Book Shop']);
    expect(archive.receipts[0].line_items).toEqual([{ position: 0, description: 'Filter coffee', quantity: 1, amount_minor: 1000 }]);
    const priceHike = archive.receipts[1].alerts.find((alert: Record<string, unknown>) => alert.type === 'price_hike');
    expect(priceHike.related_receipt_id).toBe(archive.receipts[0].id);
    expect(archive.receipts[0]).not.toHaveProperty('stored_path');
    expect(archive.receipts[0]).not.toHaveProperty('source_meta');
  });

  it('names the file by date and sends it as an uncached attachment', async () => {
    const response = await exportWith(source.store);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toMatch(/attachment; filename="keepsafe-backup-\d{4}-\d{2}-\d{2}\.keepsafe\.json"/);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('keeps the Vault Password and any Gemini API key out of the file, even when the key is set', async () => {
    const previous = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = API_KEY;
    try {
      const text = await (await exportWith(source.store)).text();
      expect(text).not.toContain(PASS);
      expect(text).not.toContain(encodePassphraseHeader(PASS));
      expect(text).not.toContain(API_KEY);
      expect(text).not.toMatch(/passphrase|password|api[_-]?key|gemini/i);
      expect(keysOf(JSON.parse(text)).filter((key) => /pass|secret|api[_-]?key|gemini|token/i.test(key))).toEqual([]);
    } finally {
      if (previous === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = previous;
    }
  });

  it('refuses a missing or wrong Vault Password', async () => {
    expect((await exportWith(source.store, null)).status).toBe(401);
    const wrong = await exportWith(source.store, OTHER_PASS);
    expect(wrong.status).toBe(401);
    expect(await wrong.json()).toMatchObject({ error: 'wrong_passphrase' });
  });

  it('refuses a safe whose documents have no stored key record, because the backup could not be opened later', async () => {
    const db = freshDb();
    opened.push(db);
    const created = await createVaultEnvelope(PASS, 'default', NOW);
    await addBrowserDocument(localStore(db), created.dek, 'Unkeyed card');
    const response = await exportWith(localStore(db));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: 'cannot_verify_safe' });
  });

  it('backs up a safe that holds only receipts, and restores it', async () => {
    const db = freshDb();
    opened.push(db);
    addReceipt(db, 'only-receipt', { merchant: 'Solo Store' });
    const response = await exportWith(localStore(db), OTHER_PASS);
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({ documents: [], vault: { envelope: null } });
    const target = freshTarget();
    const restored = await restoreInto(target.store, text, OTHER_PASS);
    expect(restored.status).toBe(200);
    expect(await restored.json()).toMatchObject({ status: 'restored', receipts: { added: 1 }, documents: { added: 0 } });
  });

  it('refuses to make a backup while an encrypted file is missing from storage', async () => {
    const db = freshDb();
    opened.push(db);
    const store = localStore(db);
    await addPassport(store, 'Y8888888');
    const { stored_path: storedPath } = db.prepare('SELECT stored_path FROM personal_documents').get() as { stored_path: string };
    fs.rmSync(storedPath, { force: true });
    const response = await exportWith(store);
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: 'backup_incomplete' });
  });
});

describe('restore', () => {
  it('restores into an empty safe with the same documents, receipts and IDs, and the files open with the Vault Password', async () => {
    // Remove the encrypted files, so every file below has to come back from the backup alone.
    fs.rmSync(vaultDir(), { recursive: true, force: true });
    const target = freshTarget();
    const response = await restoreInto(target.store, sourceText);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: 'restored',
      documents: { added: 3, already_present: 0, failed: 0 },
      receipts: { added: 2, already_present: 0, failed: 0 },
      key_record_restored: true,
    });

    const ids = (target.db.prepare('SELECT id FROM personal_documents ORDER BY id').all() as Array<{ id: number }>).map((row) => row.id);
    expect(ids).toEqual([source.passportId, source.passport2Id, source.browserId]);

    const file = await readDocumentFile(target.store, source.passportId, PASS);
    expect(file.status).toBe('ok');
    if (file.status === 'ok') expect(Buffer.from(file.bytes).equals(Buffer.from(passportPdf('L1234567')))).toBe(true);

    const dek = await verifyAndUnwrapEnvelope(PASS, readEnvelope(target.db));
    const payload = target.db.prepare('SELECT encrypted_payload, iv FROM personal_documents WHERE id = ?').get(source.browserId) as {
      encrypted_payload: Buffer;
      iv: string;
    };
    const plain = await decryptPayload(dek, new Uint8Array(payload.encrypted_payload), fromBase64(payload.iv), BROWSER_AAD);
    expect(JSON.parse(new TextDecoder().decode(plain))).toEqual({ label: 'Gym membership card', note: 'gym card' });

    expect(target.db.prepare('SELECT id, merchant FROM receipts ORDER BY id').all()).toEqual([
      { id: source.receiptA, merchant: 'Corner Cafe' },
      { id: source.receiptB, merchant: 'Book Shop' },
    ]);
    expect(target.db.prepare("SELECT related_receipt_id FROM alerts WHERE type = 'price_hike'").get()).toEqual({
      related_receipt_id: source.receiptA,
    });

    // Exporting the restored safe gives back the same content, so nothing was lost or altered on the way.
    const again = JSON.parse(await (await exportWith(target.store)).text()) as Record<string, unknown>;
    expect(comparable(again)).toEqual(comparable(JSON.parse(sourceText) as Record<string, unknown>));
  });

  it('adds nothing on a second restore, and reports what the safe already held', async () => {
    const target = freshTarget();
    expect((await restoreInto(target.store, sourceText)).status).toBe(200);
    const before = counts(target.db);
    const filesBefore = fs.readdirSync(vaultDir()).length;
    const response = await restoreInto(target.store, sourceText);
    expect(await response.json()).toMatchObject({
      status: 'restored',
      documents: { added: 0, already_present: 3, failed: 0 },
      receipts: { added: 0, already_present: 2, failed: 0 },
      key_record_restored: false,
    });
    expect(counts(target.db)).toEqual(before);
    expect(fs.readdirSync(vaultDir()).length).toBe(filesBefore);
  });

  it('keeps a record that already uses an incoming ID, and gives the incoming record a new ID', async () => {
    const target = freshTarget();
    const otherPassportId = await addPassport(target.store, 'Q5555555');
    const otherReceiptId = addReceipt(target.db, 'other-shop', { merchant: 'Other Shop' });
    const response = await restoreInto(target.store, sourceText);
    expect(await response.json()).toMatchObject({ status: 'restored', documents: { added: 3 }, receipts: { added: 2 } });

    expect(counts(target.db).documents).toBe(4);
    const kept = target.db.prepare('SELECT identifier_masked FROM personal_documents WHERE id = ?').get(otherPassportId) as {
      identifier_masked: string;
    };
    expect(kept.identifier_masked).toBe('XXXX5555');
    expect((target.db.prepare('SELECT merchant FROM receipts WHERE id = ?').get(otherReceiptId) as { merchant: string }).merchant).toBe(
      'Other Shop',
    );
    for (const last4 of ['4567', '4321']) {
      const row = target.db.prepare('SELECT id FROM personal_documents WHERE identifier_masked = ?').get(`XXXX${last4}`) as { id: number };
      expect((await readDocumentFile(target.store, row.id, PASS)).status).toBe('ok');
    }
    // The price-hike alert follows Corner Cafe to its new ID, not to the unrelated receipt that had its old ID.
    expect(
      target.db
        .prepare(
          `SELECT owner.merchant AS owner, related.merchant AS related FROM alerts a
             JOIN receipts owner ON owner.id = a.receipt_id
             JOIN receipts related ON related.id = a.related_receipt_id
           WHERE a.type = 'price_hike'`,
        )
        .get(),
    ).toEqual({ owner: 'Book Shop', related: 'Corner Cafe' });
  });

  it('refuses a damaged file and changes nothing', async () => {
    const target = freshTarget();
    const tampered = sourceText.replace('"title": "Gym membership card"', '"title": "Gym card"');
    expect(tampered).not.toBe(sourceText);
    const response = await restoreInto(target.store, tampered);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: 'invalid_backup' });
    expect(counts(target.db)).toEqual({ documents: 0, receipts: 0, line_items: 0, alerts: 0, envelopes: 0 });
  });

  it('refuses a backup made with a different Vault Password, and writes nothing', async () => {
    const target = freshTarget();
    const response = await restoreInto(target.store, sourceText, OTHER_PASS);
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: 'backup_wrong_passphrase' });
    expect(counts(target.db).documents).toBe(0);
  });

  it('refuses a Vault Password that does not open the safe it would restore into', async () => {
    const target = freshTarget();
    await addPassport(target.store, 'Z1111111');
    const response = await restoreInto(target.store, sourceText, OTHER_PASS);
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: 'wrong_passphrase' });
    expect(counts(target.db).documents).toBe(1);
  });

  it('refuses a backup from a different safe, even when both use the same Vault Password', async () => {
    const target = freshTarget();
    const other = await createVaultEnvelope(PASS, 'default', NOW);
    storeEnvelope(target.db, other.envelope);
    const response = await restoreInto(target.store, sourceText);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: 'different_safe' });
    expect(counts(target.db).documents).toBe(0);
  });

  it('refuses browser-encrypted documents that arrive without a key record to check them against', async () => {
    const archive = structuredClone(JSON.parse(sourceText) as Record<string, any>);
    const { integrity: _integrity, ...content } = archive;
    content.vault.envelope = null;
    content.documents = content.documents.filter((doc: Record<string, unknown>) => doc.ciphertext_kind === 'payload');
    const target = freshTarget();
    const response = await restoreInto(target.store, await sealBackup(content as BackupContent));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: 'backup_cannot_verify' });
    expect(counts(target.db).documents).toBe(0);
  });

  it('answers cross-site requests, missing passwords and malformed files without touching the safe', async () => {
    const cross = await handleExportVaultBackup(
      new Request('http://localhost/api/vault/backup', {
        headers: { 'x-vault-passphrase': encodePassphraseHeader(PASS), 'sec-fetch-site': 'cross-site' },
      }),
      { store: source.store },
    );
    expect(cross.status).toBe(403);
    expect((await handleExportVaultBackup(new Request('http://localhost/api/vault/backup'), { store: source.store })).status).toBe(401);

    const target = freshTarget();
    expect((await restoreInto(target.store, '{"format":')).status).toBe(400);
    expect((await restoreInto(target.store, sourceText, null)).status).toBe(401);
    expect(counts(target.db).documents).toBe(0);
  });

  it('checks a Vault Password against the safe the same way the export does', async () => {
    expect(await checkSafePassphrase(source.store, PASS)).toBe('ok');
    expect(await checkSafePassphrase(source.store, OTHER_PASS)).toBe('wrong');
    expect(await checkSafePassphrase(source.store, 'short')).toBe('wrong');
    const content = await buildSafeBackup(source.store, new Date(NOW));
    expect(content.created_at).toBe(NOW);
    const target = freshTarget();
    const parsed = await parseBackup(sourceText);
    expect((await restoreSafeBackup(target.store, parsed)).documents.added).toBe(3);
  });
});

describe('Cloudflare D1 storage', () => {
  it('round-trips documents, encrypted files and receipts through the D1 tables', async () => {
    vi.stubEnv('PAPERTRAIL_RUNTIME', 'cloudflare');
    const first = sqliteWithD1Schema();
    const second = sqliteWithD1Schema();
    try {
      const firstShim = d1Shim(first);
      d1Env = { DB: firstShim };
      const firstStore = d1Store(firstShim as unknown as D1Database);
      await addPassport(firstStore, 'N2468024');
      const created = await createVaultEnvelope(PASS, 'default', NOW);
      storeEnvelope(first, created.envelope);
      await addBrowserDocument(firstStore, created.dek, 'Metro card');
      addReceipt(first, 'd1-cafe', { merchant: 'D1 Cafe' });

      const exported = await exportWith(firstStore);
      expect(exported.status).toBe(200);
      const text = await exported.text();

      const secondShim = d1Shim(second);
      d1Env = { DB: secondShim };
      const secondStore = d1Store(secondShim as unknown as D1Database);
      const restored = await restoreInto(secondStore, text);
      expect(restored.status).toBe(200);
      expect(await restored.json()).toMatchObject({ status: 'restored', documents: { added: 2 }, receipts: { added: 1 } });

      expect((second.prepare('SELECT COUNT(*) AS n FROM vault_blobs').get() as { n: number }).n).toBe(1);
      const file = await readDocumentFile(secondStore, 1, PASS);
      expect(file.status).toBe('ok');
      const dek = await verifyAndUnwrapEnvelope(PASS, readEnvelope(second));
      const payload = second.prepare('SELECT encrypted_payload, iv FROM personal_documents WHERE id = 2').get() as {
        encrypted_payload: Buffer;
        iv: string;
      };
      const plain = await decryptPayload(dek, new Uint8Array(payload.encrypted_payload), fromBase64(payload.iv), BROWSER_AAD);
      expect(JSON.parse(new TextDecoder().decode(plain))).toEqual({ label: 'Metro card', note: 'gym card' });
      expect(second.prepare('SELECT merchant FROM receipts').all()).toEqual([{ merchant: 'D1 Cafe' }]);
    } finally {
      vi.unstubAllEnvs();
      d1Env = undefined;
      first.close();
      second.close();
    }
  });
});
