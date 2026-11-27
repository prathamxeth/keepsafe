import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Database } from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshDb } from '@/test/helpers/db';
import { startWatcher, type WatcherInstance } from '@/lib/ingest/watcher';
import { fixtureBytes } from '@/test/helpers/fixtures';

let root: string;
let watchDir: string;
let db: Database;
let watcher: WatcherInstance | undefined;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'papertrail-watcher-'));
  watchDir = path.join(root, 'inbox');
  fs.mkdirSync(watchDir);
  db = freshDb();
});

afterEach(async () => {
  if (watcher) await watcher.close();
  watcher = undefined;
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const count = (table: string): number =>
  (db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count;

async function waitFor(predicate: () => boolean, timeoutMs = 1800): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error(`condition was not met within ${timeoutMs}ms`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function start(): WatcherInstance {
  watcher = startWatcher({ watchDir, db, deps: { vaultDir: path.join(root, 'vault') } });
  return watcher;
}

describe('inbox watcher', () => {
  it('ingests a dropped accepted file within two seconds', async () => {
    const instance = start();
    const file = path.join(watchDir, 'electronics.pdf');
    fs.writeFileSync(file, fixtureBytes('electronics-warranty'));

    await waitFor(() => count('receipts') === 1);
    await instance.drain();
    const row = db.prepare('SELECT original_filename, source, merchant, total_minor FROM receipts').get() as Record<string, unknown>;
    expect(row).toEqual({
      original_filename: 'electronics.pdf',
      source: 'watcher',
      merchant: 'BestBuy',
      total_minor: 34999,
    });
    expect(fs.existsSync(file)).toBe(true);
  });

  it('ignores dotfiles, .failed, temporary suffixes, and unsupported extensions', async () => {
    const instance = start();
    const valid = fixtureBytes('edge-jpy');
    fs.mkdirSync(path.join(watchDir, '.failed'));
    fs.writeFileSync(path.join(watchDir, '.hidden.pdf'), valid);
    fs.writeFileSync(path.join(watchDir, '.failed', 'already.pdf'), valid);
    fs.writeFileSync(path.join(watchDir, 'partial.pdf.tmp'), valid);
    fs.writeFileSync(path.join(watchDir, 'download.part'), valid);
    fs.writeFileSync(path.join(watchDir, 'editor.swp'), valid);
    fs.writeFileSync(path.join(watchDir, 'receipt.txt'), valid);
    await new Promise((resolve) => setTimeout(resolve, 900));
    await instance.drain();

    expect(count('receipts')).toBe(0);
    expect(fs.existsSync(path.join(watchDir, '.hidden.pdf'))).toBe(true);
    expect(fs.existsSync(path.join(watchDir, '.failed', 'already.pdf'))).toBe(true);
    expect(fs.existsSync(path.join(watchDir, 'receipt.txt'))).toBe(true);
  });

  it('filters accepted extensions case-insensitively and leaves unsupported files untouched', async () => {
    start();
    fs.writeFileSync(path.join(watchDir, 'receipt.PnG'), fixtureBytes('edge-jpy'));
    fs.writeFileSync(path.join(watchDir, 'receipt.gif'), fixtureBytes('edge-jpy'));
    await waitFor(() => count('receipts') === 1);
    expect(fs.existsSync(path.join(watchDir, 'receipt.gif'))).toBe(true);
    expect((db.prepare('SELECT original_filename, mime_type FROM receipts').get() as Record<string, unknown>)).toEqual({
      original_filename: 'receipt.PnG',
      mime_type: 'text/plain',
    });
  });

  it('returns the same global singleton on a second start', async () => {
    const first = start();
    const second = startWatcher({ watchDir: path.join(root, 'another-inbox'), db });
    expect(second).toBe(first);
    await first.close();
    watcher = undefined;
  });

  it('restarting the watcher on the same folder is idempotent', async () => {
    const file = path.join(watchDir, 'same.pdf');
    fs.writeFileSync(file, fixtureBytes('streaming-latest'));
    const first = start();
    await waitFor(() => count('receipts') === 1);
    await first.drain();
    await first.close();
    watcher = undefined;

    const second = start();
    await new Promise((resolve) => setTimeout(resolve, 800));
    await second.drain();
    expect(count('receipts')).toBe(1);
    expect(count('line_items')).toBe(1);
  });

  it('serializes add events through one ingestion at a time', async () => {
    const instance = start();
    fs.writeFileSync(path.join(watchDir, 'one.jpg'), fixtureBytes('edge-jpy'));
    fs.writeFileSync(path.join(watchDir, 'two.jpeg'), fixtureBytes('edge-kwd'));
    await waitFor(() => count('receipts') === 2);
    await instance.drain();
    expect(count('receipts')).toBe(2);
  });
});
