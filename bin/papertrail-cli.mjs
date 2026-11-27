#!/usr/bin/env node
/**
 * PaperTrail's zero-dependency command-line bridge. It uses only Node's built-ins plus the local
 * app's already-installed better-sqlite3 for the status fallback. Ingest, ask and calendar export
 * prefer the running local server because that keeps one extraction/persistence path; status can
 * read SQLite directly when the server is stopped.
 *
 * Examples:
 *   papertrail ingest ~/Desktop/receipt.pdf
 *   papertrail ask "When does my headphones warranty expire?"
 *   papertrail export-ics --output ~/Desktop/papertrail.ics
 *   papertrail status
 */
import { createRequire } from 'node:module';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const require = createRequire(import.meta.url);
const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_URL = process.env.PAPERTRAIL_URL || 'http://localhost:3000';
const DEFAULT_DB = process.env.PAPERTRAIL_DB_PATH || './data/papertrail.db';

/** A deliberately small .env reader for the one CLI secret, without adding a dotenv dependency. */
function tokenFromEnvFile(file) {
  if (!existsSync(file)) return null;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?PAPERTRAIL_SHARE_TOKEN\s*=\s*(.*)$/.exec(line);
    if (match === null) continue;
    const value = match[1].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      return value.slice(1, -1).trim();
    }
    return value.replace(/\s+#.*$/, '').trim();
  }
  return null;
}

function configuredToken() {
  const fromEnvironment = process.env.PAPERTRAIL_SHARE_TOKEN?.trim();
  if (fromEnvironment) return fromEnvironment;
  for (const name of ['.env.local', '.env']) {
    const fromFile = tokenFromEnvFile(resolve(PROJECT_ROOT, name));
    if (fromFile) return fromFile;
  }
  return '';
}

const TOKEN = configuredToken();

function usage() {
  console.log(`PaperTrail local CLI

Usage:
  papertrail ingest <file...> [--url URL]
  papertrail ask "<question>" [--url URL]
  papertrail export-ics [--output FILE] [--kind all|return|warranty] [--from YYYY-MM-DD] [--alarm 0-60|none]
  papertrail status [--url URL] [--db FILE]

  --pause-on-error           wait for Enter after a failure (used by Send To and Open With)

Environment:
  PAPERTRAIL_URL             local server URL (default: http://localhost:3000)
  PAPERTRAIL_DB_PATH         SQLite fallback for status
  PAPERTRAIL_SHARE_TOKEN     optional whole-app access token
`);
}

function takeFlag(args, name) {
  const i = args.indexOf(name);
  if (i === -1) return null;
  const value = args[i + 1];
  if (!value || value.startsWith('--')) throw new Error(`${name} needs a value`);
  args.splice(i, 2);
  return value;
}

function serverUrl(args) {
  return (takeFlag(args, '--url') || DEFAULT_URL).replace(/\/$/, '');
}

function headers(extra = {}) {
  return TOKEN ? { ...extra, 'X-PaperTrail-Token': TOKEN } : extra;
}

/** Time limits per call. OCR of a scanned page can take tens of seconds, so ingest waits longest. */
const TIMEOUT_MS = { status: 3000, query: 15000, ingest: 120000 };

/** Only connection failures can fall back to SQLite for `status`; HTTP errors must stay visible. */
class UnreachableError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UnreachableError';
  }
}

function serverOrigin(url) {
  return new URL(url).origin;
}

async function request(url, options = {}, timeoutMs = TIMEOUT_MS.query) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal, headers: headers(options.headers || {}) });
  } catch (error) {
    const origin = serverOrigin(url);
    if (error?.name === 'AbortError') throw new UnreachableError(`no answer from ${origin} within ${timeoutMs / 1000}s`);
    throw new UnreachableError(`cannot reach PaperTrail at ${origin}. Is it running?`);
  } finally {
    clearTimeout(timer);
  }
}

async function getJson(url, options = {}, timeoutMs) {
  const response = await request(url, options, timeoutMs);
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`${response.status} ${JSON.stringify(body)}`);
  return body;
}

/** `ingest <file...>`: every file goes in one multipart request, like a multi-file drop. */
async function ingest(args) {
  const base = serverUrl(args);
  const files = args.filter((a) => !a.startsWith('--'));
  if (files.length === 0) throw new Error('ingest needs at least one file path');
  const form = new FormData();
  for (const file of files) {
    form.append('files', new Blob([readFileSync(resolve(file))]), file.split(/[\\/]/).pop());
  }
  const body = await getJson(`${base}/api/ingest/upload`, { method: 'POST', body: form }, TIMEOUT_MS.ingest);
  console.log(JSON.stringify(body, null, 2));
}

async function ask(args) {
  const base = serverUrl(args);
  const question = args.filter((a) => !a.startsWith('--')).join(' ').trim();
  if (question === '') throw new Error('ask needs a quoted question');
  const body = await getJson(`${base}/api/ask`, {
    method: 'POST',
    headers: headers({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ question }),
  });
  console.log(body.answer || JSON.stringify(body, null, 2));
}

async function exportIcs(args) {
  const output = takeFlag(args, '--output') || 'papertrail-deadlines.ics';
  const kind = takeFlag(args, '--kind');
  const from = takeFlag(args, '--from');
  const alarm = takeFlag(args, '--alarm');
  const query = new URLSearchParams();
  if (kind) query.set('kind', kind);
  if (from) query.set('from', from);
  if (alarm) query.set('alarm', alarm);
  const response = await request(`${serverUrl(args)}/api/calendar.ics?${query}`, { headers: headers() });
  if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
  writeFileSync(resolve(output), Buffer.from(await response.arrayBuffer()));
  console.log(`Wrote ${output}`);
}

function localStatus(dbPath) {
  if (!existsSync(dbPath)) throw new Error(`SQLite database not found at ${dbPath}`);
  const Database = require('better-sqlite3');
  const db = new Database(dbPath, { readonly: true });
  try {
    const row = db.prepare(`SELECT
      (SELECT COUNT(*) FROM receipts) AS receipts,
      (SELECT COUNT(*) FROM receipts WHERE needs_review = 1) AS needs_review,
      (SELECT COUNT(*) FROM alerts WHERE resolved_at IS NULL) AS open_alerts,
      (SELECT COALESCE(MAX(id), 0) FROM receipts) AS max_receipt_id,
      (SELECT COALESCE(MAX(id), 0) FROM alerts) AS max_alert_id`).get();
    console.log(JSON.stringify({ source: 'sqlite', ...row }, null, 2));
  } finally {
    db.close();
  }
}

async function status(args) {
  const db = takeFlag(args, '--db') || DEFAULT_DB;
  try {
    const body = await getJson(`${serverUrl(args)}/api/vault/version`, {}, TIMEOUT_MS.status);
    console.log(JSON.stringify({ source: 'server', ...body }, null, 2));
  } catch (error) {
    // The server may be stopped; status is intentionally still useful locally. An HTTP response,
    // including 401 from token authentication, is not an outage and must not read a stale database.
    if (error instanceof UnreachableError) {
      if (existsSync(db)) return localStatus(db);
      throw new Error(`PaperTrail is not running and no local database was found (${error.message})`);
    }
    throw error;
  }
}

async function main() {
  const args = process.argv.slice(2);
  const command = args.shift();
  if (!command || command === '--help' || command === '-h') {
    usage();
    return;
  }
  if (command === 'ingest') return ingest(args);
  if (command === 'ask') return ask(args);
  if (command === 'export-ics') return exportIcs(args);
  if (command === 'status') return status(args);
  throw new Error(`unknown command: ${command}`);
}

/** Keeps a terminal opened by Send To or Open With visible until the user has read the error. */
function waitForEnter() {
  if (!process.stdin.isTTY) return Promise.resolve();
  process.stderr.write('Press Enter to close.\n');
  return new Promise((resolve) => process.stdin.once('data', () => resolve()));
}

const pauseOnError = process.argv.includes('--pause-on-error');
if (pauseOnError) process.argv.splice(process.argv.indexOf('--pause-on-error'), 1);

main().catch(async (error) => {
  console.error(`papertrail: ${error.message}`);
  process.exitCode = 1;
  if (pauseOnError) {
    await waitForEnter();
    process.exit(1);
  }
});
