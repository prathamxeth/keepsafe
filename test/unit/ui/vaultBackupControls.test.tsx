// Safe backup controls in the Devices panel: what the person sees, and the plain-English account of
// every download and restore. The network is injected, so no server or browser is needed.
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LOCKED_BACKUP_HINT, VaultBackupControls } from '@/components/VaultBackupControls';
import {
  BACKUP_ENDPOINT,
  describeBackupFailure,
  downloadSafeBackup,
  type FetchLike,
  restoreFromBackup,
  type RestoreReport,
  summarizeRestore,
} from '@/components/vaultBackupFlow';
import { encodePassphraseHeader } from '@/lib/documents/passphraseHeader';
import { type BackupContent, sealBackup } from '@/lib/security/vaultBackup';
import { createVaultSession } from '@/lib/security/vaultSession';

const PASS = 'correct horse battery staple';
const NOW = '2026-03-14T10:00:00.000Z';
/** Timers are stubbed so a session never keeps the test process alive. */
const quietSession = () => createVaultSession({ setTimer: () => undefined, clearTimer: () => undefined });

async function emptyBackupText(): Promise<string> {
  const content: BackupContent = { format: 'keepsafe-backup', version: 1, created_at: NOW, vault: { envelope: null }, documents: [], receipts: [] };
  return sealBackup(content);
}

/** A fetch that answers with the queued responses, in order, and records every call. */
function fetchReturning(...responses: Array<Response | Error>): { fetcher: FetchLike; calls: Array<{ input: string; init: RequestInit | undefined }> } {
  const calls: Array<{ input: string; init: RequestInit | undefined }> = [];
  const queue = [...responses];
  const fetcher: FetchLike = async (input, init) => {
    calls.push({ input, init });
    const next = queue.shift();
    if (next === undefined) throw new Error('no response was queued');
    if (next instanceof Error) throw next;
    return next;
  };
  return { fetcher, calls };
}

/** The opening tag of the button whose visible text is `label`. */
function buttonOpening(html: string, label: string): string {
  const at = html.indexOf(label);
  const open = html.lastIndexOf('<button', at);
  return html.slice(open, html.indexOf('>', open) + 1);
}

/** The visible text of rendered HTML, without markup. */
const visibleText = (html: string): string => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

/** Terms a person should never be shown. */
const TECHNICAL_TERMS = /\b(API|JSON|SHA|PBKDF2|digest|endpoint|schema|checksum|SQLite|D1|blob|ciphertext|envelope|canary|header|base64|IV|DEK|KEK)\b/;

const tally = (added = 0, already_present = 0, failed = 0) => ({ added, already_present, failed });
const report = (documents = tally(), receipts = tally(), key_record_restored = false): RestoreReport => ({
  status: 'restored',
  documents,
  receipts,
  key_record_restored,
});

describe('Safe backup controls', () => {
  it('shows both actions under their plain names, held until the vault is unlocked', () => {
    const html = renderToString(createElement(VaultBackupControls, { session: quietSession() }));
    expect(visibleText(html)).toContain('Download Safe Backup');
    expect(visibleText(html)).toContain('Restore from Backup');
    expect(visibleText(html)).toContain(LOCKED_BACKUP_HINT);
    expect(buttonOpening(html, 'Download Safe Backup')).toContain('disabled');
    expect(buttonOpening(html, 'Restore from Backup')).toContain('disabled');
  });

  it('enables both actions once the Personal Vault is unlocked in this browser', () => {
    const session = quietSession();
    session.unlock(PASS);
    const html = renderToString(createElement(VaultBackupControls, { session }));
    expect(buttonOpening(html, 'Download Safe Backup')).not.toContain('disabled');
    expect(buttonOpening(html, 'Restore from Backup')).not.toContain('disabled');
    expect(visibleText(html)).not.toContain(LOCKED_BACKUP_HINT);
  });

  it('accepts only backup files in the file picker', () => {
    const html = renderToString(createElement(VaultBackupControls, { session: quietSession() }));
    expect(html).toContain('accept=".keepsafe.json,.json,application/json"');
    expect(html).toContain('aria-label="Backup file to restore"');
  });

  it('is mounted in the Devices panel', () => {
    const source = fs.readFileSync(path.join(process.cwd(), 'components', 'HeaderStatusControls.tsx'), 'utf8');
    expect(source).toContain("import { VaultBackupControls } from './VaultBackupControls';");
    expect(source).toContain('<VaultBackupControls />');
  });
});

describe('downloading the safe', () => {
  it('asks for the whole safe with the Vault Password header, and reports what the file holds', async () => {
    const response = new Response(await emptyBackupText(), {
      status: 200,
      headers: { 'content-disposition': 'attachment; filename="keepsafe-backup-2026-03-14.keepsafe.json"' },
    });
    const { fetcher, calls } = fetchReturning(response);
    const outcome = await downloadSafeBackup(PASS, fetcher);
    expect(outcome).toMatchObject({
      ok: true,
      fileName: 'keepsafe-backup-2026-03-14.keepsafe.json',
      message: 'Backup ready: 0 documents and 0 receipts.',
    });
    expect(calls[0].input).toBe(BACKUP_ENDPOINT);
    expect((calls[0].init?.headers as Record<string, string>)['X-Vault-Passphrase']).toBe(encodePassphraseHeader(PASS));
  });

  it.each<[number, string, string]>([
    [401, 'vault_locked', 'Unlock your Personal Vault first'],
    [401, 'wrong_passphrase', "doesn't open this safe"],
    [409, 'cannot_verify_safe', "can't check your Vault Password"],
    [500, 'backup_incomplete', "missing from this device's storage"],
  ])('explains a %i answer (%s) in plain words', async (status, error, expected) => {
    const { fetcher } = fetchReturning(Response.json({ error }, { status }));
    const outcome = await downloadSafeBackup(PASS, fetcher);
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toContain(expected);
  });

  it('says the server could not be reached when the request fails', async () => {
    const { fetcher } = fetchReturning(new Error('offline'));
    expect(await downloadSafeBackup(PASS, fetcher)).toEqual({ ok: false, message: 'Could not reach KeepSafe. Is it still running?' });
  });

  it('refuses to save a file that does not check out', async () => {
    const { fetcher } = fetchReturning(new Response('{"format":"other"}', { status: 200 }));
    expect(await downloadSafeBackup(PASS, fetcher)).toEqual({
      ok: false,
      message: 'The backup came back damaged, so it was not saved. Try again.',
    });
  });
});

describe('restoring a backup file', () => {
  it('checks the file, sends it with the Vault Password header, and reports progress and what was added', async () => {
    const restored: RestoreReport = {
      status: 'restored',
      documents: { added: 2, already_present: 1, failed: 0 },
      receipts: { added: 0, already_present: 0, failed: 0 },
      key_record_restored: true,
    };
    const { fetcher, calls } = fetchReturning(Response.json(restored, { status: 200 }));
    const stages: string[] = [];
    const outcome = await restoreFromBackup(await emptyBackupText(), PASS, { fetcher, onStage: (stage) => stages.push(stage) });
    expect(stages).toEqual(['Checking the backup file…', 'Adding what is missing from your safe…']);
    expect(outcome).toEqual({
      ok: true,
      report: restored,
      message: "Added 2 documents. 1 item was already in your safe and skipped. Your safe's unlock details were restored.",
    });
    expect(calls[0].init?.method).toBe('POST');
    expect((calls[0].init?.headers as Record<string, string>)['X-Vault-Passphrase']).toBe(encodePassphraseHeader(PASS));
  });

  it('stops before sending a file that is not a KeepSafe backup', async () => {
    const { fetcher, calls } = fetchReturning();
    expect(await restoreFromBackup('{"notes":"my passport photos"}', PASS, { fetcher })).toEqual({
      ok: false,
      message: 'This file is not a KeepSafe backup.',
    });
    expect(calls).toHaveLength(0);
  });

  it.each<[number, string, string]>([
    [401, 'backup_wrong_passphrase', 'made with a different Vault Password'],
    [401, 'wrong_passphrase', "doesn't open this safe"],
    [409, 'different_safe', 'belongs to a different safe'],
    [422, 'backup_cannot_verify', 'no key record'],
    [413, 'backup_too_large', 'too large'],
  ])('explains a %i answer (%s) and says nothing was changed where that is true', async (status, error, expected) => {
    const { fetcher } = fetchReturning(Response.json({ error }, { status }));
    const outcome = await restoreFromBackup(await emptyBackupText(), PASS, { fetcher });
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toContain(expected);
  });
});

describe('plain-English summaries', () => {
  it('says when nothing new was needed, and counts what was already there', () => {
    expect(summarizeRestore(report())).toBe('Nothing new to add.');
    expect(summarizeRestore(report(tally(0, 2), tally(0, 1)))).toBe('Nothing new to add. 3 items were already in your safe and skipped.');
  });

  it('counts documents and receipts separately, with the right plurals', () => {
    expect(summarizeRestore(report(tally(1), tally(2)))).toBe('Added 1 document and 2 receipts.');
    expect(summarizeRestore(report(tally(3), tally(0)))).toBe('Added 3 documents.');
  });

  it('reports items that could not be restored, and says how to retry them', () => {
    expect(summarizeRestore(report(tally(1, 0, 1), tally(0, 0, 2)))).toBe(
      'Added 1 document. 3 items could not be restored. Run the restore again to retry them.',
    );
  });

  it('gives a plain message for an unexpected answer', () => {
    expect(describeBackupFailure(500, null, 'restore')).toBe('The backup could not be restored. Try again.');
    expect(describeBackupFailure(500, null, 'download')).toBe('The backup could not be made. Your safe was not changed.');
  });

  it('keeps technical terms out of everything the person reads', () => {
    const codes = [
      'backup_wrong_passphrase',
      'backup_cannot_verify',
      'different_safe',
      'backup_incomplete',
      'vault_locked',
      'wrong_passphrase',
      'cannot_verify_safe',
      'invalid_backup',
      'backup_too_large',
      null,
    ];
    const messages: string[] = [LOCKED_BACKUP_HINT, summarizeRestore(report(tally(2, 1, 1), tally(1), true))];
    for (const status of [400, 401, 403, 409, 413, 422, 500]) {
      for (const code of codes) {
        for (const action of ['download', 'restore'] as const) messages.push(describeBackupFailure(status, code, action));
      }
    }
    messages.push(visibleText(renderToString(createElement(VaultBackupControls, { session: quietSession() }))));
    for (const message of messages) expect(message).not.toMatch(TECHNICAL_TERMS);
  });
});
