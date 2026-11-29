// The safe across browser sessions, end to end: the browser code in components/ talks to the real route handlers over an
// in-memory database. A "session" is a fresh unlock with nothing kept in memory. The proofs:
//   - the key record stored at first setup is the one every later unlock unwraps, so documents decrypt in any session;
//   - no request, in any flow, carries the Vault Password;
//   - a backup downloaded from one device restores into a new device and opens there.
import fs from 'node:fs';
import type { Database } from 'better-sqlite3';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const root = vi.hoisted(() => {
  const fsSync = require('node:fs') as typeof import('node:fs');
  const dir = fsSync.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'pt-sessions-'));
  process.env.PAPERTRAIL_VAULT_DIR = require('node:path').join(dir, 'vault');
  return dir;
});

import { downloadSafeBackup, restoreFromBackup, restoreIntoNewSafe } from '@/components/vaultBackupFlow';
import { DOCUMENT_AAD, downloadVaultDocument, listVaultDocuments, revealVaultDocument } from '@/components/vaultDocuments';
import { openSafe, unlockSafe } from '@/components/vaultSafe';
import { serializeSensitivePayload } from '@/lib/documents/domain';
import { encodePassphraseHeader } from '@/lib/documents/passphraseHeader';
import { createDocument } from '@/lib/documents/service';
import { localStore, type SqlStore } from '@/lib/documents/store';
import { encryptPayload, toBase64 } from '@/lib/security/vaultCrypto';
import { freshDb } from '../helpers/db';
import { browserServer, type BrowserServer } from '../helpers/browserServer';
import { buildPdf } from '../helpers/pdf';

const PASS = 'correct horse battery staple';
const OTHER_PASS = 'a different passphrase entirely';
const PASSPORT = ['REPUBLIC OF INDIA', 'PASSPORT', 'Passport No: L1234567', 'Surname', 'VERMA', 'Given Names', 'ASHA', 'Date of Expiry 11 Apr 2031'];

const opened: Database[] = [];
function newDevice(): { db: Database; store: SqlStore; server: BrowserServer } {
  const db = freshDb();
  opened.push(db);
  const store = localStore(db);
  return { db, store, server: browserServer(store) };
}

afterEach(() => {
  for (const db of opened.splice(0)) db.close();
  fs.rmSync(process.env.PAPERTRAIL_VAULT_DIR as string, { recursive: true, force: true });
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const keysOf = (passphrase: string, dek: CryptoKey) => ({ passphrase, dek });

/** What PersonalVault's AddDocument sends: the file sealed in the browser, with only public metadata beside it. */
async function addBrowserDocument(server: BrowserServer, dek: CryptoKey, file: Uint8Array, filename: string, title: string): Promise<number> {
  const plaintext = serializeSensitivePayload({
    version: 1,
    identifier: 'L1234567',
    identifierValid: true,
    dateOfBirth: '1990-05-17',
    address: '12 Residency Road, Pune',
    notes: 'renew at the PSK',
    originalFilename: filename,
    mrz: null,
    bytes: toBase64(file),
  });
  const sealed = await encryptPayload(dek, plaintext, DOCUMENT_AAD);
  const response = await server.fetcher('/api/documents', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      vault_id: 'default',
      country_code: 'IN',
      doc_type: 'passport',
      title,
      holder_profile: 'Self',
      holder_name: null,
      identifier_masked: '[REDACTED]',
      encrypted_payload: toBase64(sealed.ciphertext),
      iv: toBase64(sealed.iv),
      mime_type: 'application/pdf',
      issued_on: null,
      expires_on: '2031-04-11',
      reminder_days: [90, 30, 7],
      needs_review: false,
      review_reasons: [],
    }),
  });
  const body = (await response.json()) as { id: number };
  expect(response.status).toBe(201);
  return body.id;
}

describe('a safe across sessions', () => {
  let device: ReturnType<typeof newDevice>;
  const pdf = (): Uint8Array => buildPdf(PASSPORT);
  beforeEach(() => {
    device = newDevice();
  });

  it('stores the key record at first setup, and every later unlock unwraps that same record', async () => {
    const { db, server } = device;
    expect(await openSafe(PASS, server.fetcher)).toEqual({ status: 'missing' });

    const first = await unlockSafe(PASS, server.fetcher);
    expect(first.status).toBe('ok');
    const stored = db.prepare('SELECT * FROM vault_envelopes').all() as Array<Record<string, string>>;
    expect(stored).toHaveLength(1);

    // Three more sessions: none creates, replaces or rewraps the key record.
    for (let session = 0; session < 3; session += 1) expect((await unlockSafe(PASS, server.fetcher)).status).toBe('ok');
    expect(db.prepare('SELECT * FROM vault_envelopes').all()).toEqual(stored);
  });

  it('decrypts a document in a later session, and refuses a wrong password without touching the safe', async () => {
    const { db, server } = device;
    const bytes = pdf();
    const first = await unlockSafe(PASS, server.fetcher);
    if (first.status !== 'ok') throw new Error('the first unlock failed');
    await addBrowserDocument(server, first.dek, bytes, 'passport.pdf', 'My passport');

    // A new session holds a different CryptoKey object, unwrapped from the stored record.
    const later = await unlockSafe(PASS, server.fetcher);
    if (later.status !== 'ok') throw new Error('the later unlock failed');
    expect(later.dek).not.toBe(first.dek);

    const { initialized, documents } = await listVaultDocuments(server.fetcher);
    expect(initialized).toBe(true);
    expect(documents).toHaveLength(1);
    const details = await revealVaultDocument(documents[0], keysOf(PASS, later.dek), server.fetcher);
    expect(details).toMatchObject({ identifier: 'L1234567', dob: '1990-05-17', address: '12 Residency Road, Pune', notes: 'renew at the PSK', filename: 'passport.pdf' });
    const file = await downloadVaultDocument(documents[0], keysOf(PASS, later.dek), server.fetcher);
    expect(file).toMatchObject({ fileName: 'passport.pdf', mime: 'application/pdf' });
    expect(Buffer.from(file.bytes).equals(Buffer.from(bytes))).toBe(true);

    const before = db.prepare('SELECT * FROM vault_envelopes').all();
    expect(await unlockSafe(OTHER_PASS, server.fetcher)).toEqual({ status: 'wrong' });
    expect(db.prepare('SELECT * FROM vault_envelopes').all()).toEqual(before);
  });

  it('never sends the Vault Password, or anything derived from it, in any request', async () => {
    const { server } = device;
    const first = await unlockSafe(PASS, server.fetcher);
    if (first.status !== 'ok') throw new Error('the first unlock failed');
    await addBrowserDocument(server, first.dek, pdf(), 'passport.pdf', 'My passport');
    const later = await unlockSafe(PASS, server.fetcher);
    if (later.status !== 'ok') throw new Error('the later unlock failed');
    const { documents } = await listVaultDocuments(server.fetcher);
    await revealVaultDocument(documents[0], keysOf(PASS, later.dek), server.fetcher);
    await downloadVaultDocument(documents[0], keysOf(PASS, later.dek), server.fetcher);
    const download = await downloadSafeBackup(PASS, server.fetcher);
    if (!download.ok) throw new Error(download.message);
    await restoreFromBackup(download.text, PASS, { fetcher: server.fetcher });

    expect(server.requests.length).toBeGreaterThan(8);
    for (const request of server.requests) {
      const everything = JSON.stringify(request);
      expect(everything, `${request.method} ${request.input}`).not.toContain(PASS);
      expect(everything, `${request.method} ${request.input}`).not.toContain(encodePassphraseHeader(PASS));
      expect(Object.keys(request.headers).map((name) => name.toLowerCase())).not.toContain('x-vault-passphrase');
    }
  });

  it('opens documents the server sealed before key records existed, and then stores a key record for the safe', async () => {
    const { db, store, server } = device;
    const bytes = pdf();
    const result = await createDocument(store, { bytes, filename: 'old-passport.pdf', passphrase: PASS, text: PASSPORT.join('\n') });
    if (result.status === 'rejected') throw new Error(result.reason);
    expect(db.prepare('SELECT COUNT(*) AS n FROM vault_envelopes').get()).toEqual({ n: 0 });

    // A wrong password is refused and stores nothing, so a typo cannot lock the safe to the wrong key.
    expect(await unlockSafe(OTHER_PASS, server.fetcher)).toEqual({ status: 'wrong' });
    expect(db.prepare('SELECT COUNT(*) AS n FROM vault_envelopes').get()).toEqual({ n: 0 });

    const unlocked = await unlockSafe(PASS, server.fetcher);
    if (unlocked.status !== 'ok') throw new Error('the unlock failed');
    expect(db.prepare('SELECT COUNT(*) AS n FROM vault_envelopes').get()).toEqual({ n: 1 });

    const { documents } = await listVaultDocuments(server.fetcher);
    expect(documents[0].payload_kind).toBe('file');
    const details = await revealVaultDocument(documents[0], keysOf(PASS, unlocked.dek), server.fetcher);
    expect(details).toMatchObject({ identifier: 'L1234567', filename: 'old-passport.pdf' });
    const file = await downloadVaultDocument(documents[0], keysOf(PASS, unlocked.dek), server.fetcher);
    expect(Buffer.from(file.bytes).equals(Buffer.from(bytes))).toBe(true);
  });

  it('says so when browser-encrypted documents exist but their key record was never saved', async () => {
    const { db, server } = device;
    // The old behaviour: a key made in memory, documents sealed under it, and no record stored.
    const { createVaultEnvelope } = await import('@/lib/security/vaultCrypto');
    const lost = await createVaultEnvelope(PASS, 'default', new Date().toISOString());
    await addBrowserDocument(server, lost.dek, pdf(), 'passport.pdf', 'Lost key');
    expect(await unlockSafe(PASS, server.fetcher)).toEqual({ status: 'unrecoverable' });
    expect(db.prepare('SELECT COUNT(*) AS n FROM vault_envelopes').get()).toEqual({ n: 0 });
  });
});

describe('backup export and restore', () => {
  async function safeWithDocument() {
    const device = newDevice();
    const bytes = buildPdf(PASSPORT);
    const unlocked = await unlockSafe(PASS, device.server.fetcher);
    if (unlocked.status !== 'ok') throw new Error('the unlock failed');
    await addBrowserDocument(device.server, unlocked.dek, bytes, 'passport.pdf', 'My passport');
    return { ...device, bytes };
  }

  it('downloads a backup after the password is checked here, and refuses a wrong password before asking for anything', async () => {
    const source = await safeWithDocument();
    source.server.requests.length = 0;
    const refused = await downloadSafeBackup(OTHER_PASS, source.server.fetcher);
    expect(refused).toEqual({ ok: false, message: "That Vault Password doesn't open this safe." });
    expect(source.server.requests.map((request) => request.input)).toEqual(['/api/vault/envelope']);

    const download = await downloadSafeBackup(PASS, source.server.fetcher);
    expect(download).toMatchObject({ ok: true, message: 'Backup ready: 1 document and 0 receipts.' });
  });

  it('restores into a new device, which then opens the document with the same password', async () => {
    const source = await safeWithDocument();
    const download = await downloadSafeBackup(PASS, source.server.fetcher);
    if (!download.ok) throw new Error(download.message);

    const target = newDevice();
    expect(await restoreIntoNewSafe(download.text, OTHER_PASS, { fetcher: target.server.fetcher })).toEqual({
      ok: false,
      message: "That Vault Password doesn't open this backup.",
    });
    expect(target.db.prepare('SELECT COUNT(*) AS n FROM vault_envelopes').get()).toEqual({ n: 0 });

    const restored = await restoreIntoNewSafe(download.text, PASS, { fetcher: target.server.fetcher });
    if (!restored.ok) throw new Error(restored.message);
    expect(restored.report).toMatchObject({ status: 'restored', documents: { added: 1, failed: 0 }, key_record_restored: false });
    expect(restored.message).toBe('Added 1 document.');

    // A later session on the new device unwraps the restored key record and decrypts the restored document.
    const session = await unlockSafe(PASS, target.server.fetcher);
    if (session.status !== 'ok') throw new Error('the unlock failed');
    const { documents } = await listVaultDocuments(target.server.fetcher);
    expect(documents).toHaveLength(1);
    const file = await downloadVaultDocument(documents[0], keysOf(PASS, session.dek), target.server.fetcher);
    expect(Buffer.from(file.bytes).equals(Buffer.from(source.bytes))).toBe(true);
    expect(await revealVaultDocument(documents[0], keysOf(PASS, session.dek), target.server.fetcher)).toMatchObject({ identifier: 'L1234567' });

    // Restoring again adds nothing. No request on either device carried the password.
    const again = await restoreFromBackup(download.text, PASS, { fetcher: target.server.fetcher });
    expect(again).toMatchObject({ ok: true, message: 'Nothing new to add. 1 item was already in your safe and skipped.' });
    for (const request of [...source.server.requests, ...target.server.requests]) expect(JSON.stringify(request)).not.toContain(PASS);
  });

  it('refuses to restore into a safe with the wrong password, or a backup from a different safe, and changes nothing', async () => {
    const source = await safeWithDocument();
    const download = await downloadSafeBackup(PASS, source.server.fetcher);
    if (!download.ok) throw new Error(download.message);

    const other = newDevice();
    const otherUnlock = await unlockSafe(PASS, other.server.fetcher);
    if (otherUnlock.status !== 'ok') throw new Error('the unlock failed');
    other.server.requests.length = 0;

    // The same password, but a different safe: its key record has another ID and another key.
    const foreign = await restoreFromBackup(download.text, PASS, { fetcher: other.server.fetcher });
    expect(foreign).toEqual({ ok: false, message: 'This backup belongs to a different safe, so nothing was restored.' });
    const wrong = await restoreFromBackup(download.text, OTHER_PASS, { fetcher: other.server.fetcher });
    expect(wrong).toEqual({ ok: false, message: "That Vault Password doesn't open this safe." });
    expect(other.server.requests.every((request) => request.method === 'GET')).toBe(true);
    expect(other.db.prepare('SELECT COUNT(*) AS n FROM personal_documents').get()).toEqual({ n: 0 });
  });

  it('refuses a backup whose key record claims this safe but is sealed under another key', async () => {
    const source = await safeWithDocument();
    const download = await downloadSafeBackup(PASS, source.server.fetcher);
    if (!download.ok) throw new Error(download.message);
    const archive = JSON.parse(download.text) as Record<string, any>;

    // Same safe ID, different key: the server's ID check passes, so only the browser's key check can catch it.
    const impostor = newDevice();
    const { createVaultEnvelope } = await import('@/lib/security/vaultCrypto');
    const { toRecord } = await import('@/lib/security/vaultEnvelope');
    const fake = await createVaultEnvelope(PASS, archive.vault.envelope.vault_id, new Date().toISOString());
    expect((await impostor.server.fetcher('/api/vault/envelope', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(toRecord(fake.envelope)) })).status).toBe(201);

    const result = await restoreFromBackup(download.text, PASS, { fetcher: impostor.server.fetcher });
    expect(result).toEqual({ ok: false, message: 'This backup belongs to a different safe, so nothing was restored.' });
    expect(impostor.db.prepare('SELECT COUNT(*) AS n FROM personal_documents').get()).toEqual({ n: 0 });
  });
});
