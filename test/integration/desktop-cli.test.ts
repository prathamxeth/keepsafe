import { createServer, type Server } from 'node:http';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '@/lib/db/connection';
import { persistBill } from '../helpers/series';

const CLI = path.resolve('bin/papertrail-cli.mjs');
let root: string;
let server: Server | undefined;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'pt-cli-'));
});
afterEach(() => {
  if (server !== undefined) {
    server.closeAllConnections?.();
    server.close();
    server = undefined;
  }
  rmSync(root, { recursive: true, force: true });
});

function run(args: string[], env: Record<string, string> = {}) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
}

function listen(handler: (request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse) => void): Promise<number> {
  server = createServer(handler);
  return new Promise((resolve) => server!.listen(0, '127.0.0.1', () => resolve((server!.address() as import('node:net').AddressInfo).port)));
}

describe('papertrail CLI', () => {
  it('prints help and rejects an unknown command', () => {
    const help = run(['--help']);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('papertrail ingest');
    const bad = run(['wat']);
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toContain('unknown command');
  });

  it('status falls back to the local SQLite database when the server is unavailable', () => {
    const dbPath = path.join(root, 'papertrail.db');
    const db = createDb(dbPath);
    try {
      persistBill(db, { merchant: 'CLI Shop', date: '2024-01-01', total: 100 });
    } finally {
      db.close();
    }
    const result = run(['status', '--url', 'http://127.0.0.1:1'], { PAPERTRAIL_DB_PATH: dbPath });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ source: 'sqlite', receipts: 1 });
  });

  it('ingest posts multipart, ask posts JSON, and export-ics writes bytes', async () => {
    let multipartSeen = false;
    const port = await listen((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      request.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        multipartSeen = multipartSeen || (request.url?.includes('/upload') === true && body.includes('receipt.pdf'));
        response.setHeader('Content-Type', request.url?.includes('calendar') ? 'text/calendar' : 'application/json');
        if (request.url?.includes('/upload')) response.end(JSON.stringify({ results: [{ status: 'created', receiptId: 7 }] }));
        else if (request.url?.includes('/ask')) response.end(JSON.stringify({ status: 'answered', answer: 'ok' }));
        else response.end('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n');
      });
    });
    const base = `http://127.0.0.1:${port}`;
    const file = path.join(root, 'receipt.pdf');
    writeFileSync(file, '%PDF-1.4 fake');

    const ingest = await runAsync(['ingest', file, '--url', base]);
    expect(ingest.status, `${ingest.stderr}\n${ingest.stdout}`).toBe(0);
    expect(multipartSeen).toBe(true);
    expect(JSON.parse(ingest.stdout).results[0].receiptId).toBe(7);

    const ask = await runAsync(['ask', 'how much did I spend?', '--url', base]);
    expect(ask.status).toBe(0);
    expect(ask.stdout.trim()).toBe('ok');

    const output = path.join(root, 'out.ics');
    const exported = await runAsync(['export-ics', '--url', base, '--output', output]);
    expect(exported.status).toBe(0);
    expect(readFileSync(output, 'utf8')).toContain('BEGIN:VCALENDAR');
  });

  it('ingest sends every file of a multi-file selection in one request, and the token as a header', async () => {
    let uploadBody = '';
    let tokenHeader: string | undefined;
    const port = await listen((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      request.on('end', () => {
        uploadBody = Buffer.concat(chunks).toString('utf8');
        tokenHeader = request.headers['x-papertrail-token'] as string | undefined;
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ results: [{ status: 'created' }, { status: 'duplicate' }] }));
      });
    });
    const a = path.join(root, 'first receipt.pdf');
    const b = path.join(root, 'second.png');
    writeFileSync(a, '%PDF-1.4 a');
    writeFileSync(b, 'png bytes');

    const result = await runAsync(['ingest', a, b, '--url', `http://127.0.0.1:${port}`], { PAPERTRAIL_SHARE_TOKEN: 'cli-token-1234567890' });
    expect(result.status, result.stderr).toBe(0);
    expect(uploadBody.match(/name="files"/g)).toHaveLength(2);
    expect(uploadBody).toContain('filename="first receipt.pdf"');
    expect(uploadBody).toContain('filename="second.png"');
    expect(tokenHeader).toBe('cli-token-1234567890');
  });

  it('loads PAPERTRAIL_SHARE_TOKEN from the repository .env.local when it is not in the process environment', async () => {
    let tokenHeader: string | undefined;
    const port = await listen((request, response) => {
      tokenHeader = request.headers['x-papertrail-token'] as string | undefined;
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ results: [{ status: 'created', receiptId: 1 }] }));
    });
    const copiedBin = path.join(root, 'bin');
    mkdirSync(copiedBin);
    const copiedCli = path.join(copiedBin, 'papertrail-cli.mjs');
    copyFileSync(CLI, copiedCli);
    writeFileSync(path.join(root, '.env.local'), 'PAPERTRAIL_SHARE_TOKEN="token-from-env-local-123456"\n');
    const file = path.join(root, 'receipt.pdf');
    writeFileSync(file, '%PDF-1.4 fake');

    const result = await runAsync(['ingest', file, '--url', `http://127.0.0.1:${port}`], { PAPERTRAIL_SHARE_TOKEN: '' }, copiedCli);
    expect(result.status, result.stderr).toBe(0);
    expect(tokenHeader).toBe('token-from-env-local-123456');
  });

  it('does not use the SQLite status fallback after an authenticated server responds 401', async () => {
    const dbPath = path.join(root, 'papertrail.db');
    const db = createDb(dbPath);
    try {
      persistBill(db, { merchant: 'CLI Shop', date: '2024-01-01', total: 100 });
    } finally {
      db.close();
    }
    const port = await listen((_request, response) => {
      response.statusCode = 401;
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ error: 'unauthorized' }));
    });

    const result = await runAsync(['status', '--url', `http://127.0.0.1:${port}`, '--db', dbPath]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('401');
    expect(result.stdout).not.toContain('"source": "sqlite"');
  });

  it('reports an unreachable server instead of hanging', async () => {
    const file = path.join(root, 'receipt.pdf');
    writeFileSync(file, '%PDF-1.4 fake');
    const result = await runAsync(['ingest', file, '--url', 'http://127.0.0.1:9']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('cannot reach PaperTrail at http://127.0.0.1:9');
  });
});

function runAsync(
  args: string[],
  env: Record<string, string> = {},
  cli = CLI,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += String(chunk); });
    child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}
