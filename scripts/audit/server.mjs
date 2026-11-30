// Starts an isolated PaperTrail production server for the audits: a free port and a temporary
// database, vault and inbox, so an audit never reads or changes your vault. It serves the
// production build in `projectDir`, so run `npm run build` there first.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const NEXT_BIN = path.join(REPO_ROOT, 'node_modules', 'next', 'dist', 'bin', 'next');

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/**
 * A folder that already holds English OCR data, so a PNG can be read with no network. The app
 * caches downloaded data in data/ocr-cache. Returns null when none is found; OCR then downloads
 * the data, which needs a connection.
 */
function findOcrLanguageDir(projectDir) {
  if (process.env.OCR_LANG_PATH) return process.env.OCR_LANG_PATH;
  // The app's cache folder, then the project root, where tesseract.js cached it before OCR_CACHE_DIR.
  const candidates = [path.join(projectDir, 'data', 'ocr-cache'), path.join(REPO_ROOT, 'data', 'ocr-cache'), projectDir, REPO_ROOT];
  for (const dir of candidates) {
    if (existsSync(path.join(dir, 'eng.traineddata')) || existsSync(path.join(dir, 'eng.traineddata.gz'))) return dir;
  }
  return null;
}

/** Starts `next start` and resolves once it answers. `log` collects everything it prints. */
export async function startIsolatedServer({ projectDir = REPO_ROOT } = {}) {
  if (!existsSync(path.join(projectDir, '.next', 'BUILD_ID'))) {
    throw new Error(`No production build in ${projectDir}. Run "npm run build" there first.`);
  }
  const root = mkdtempSync(path.join(os.tmpdir(), 'papertrail-audit-'));
  const port = await freePort();
  const ocrDir = findOcrLanguageDir(projectDir);
  const env = {
    ...process.env,
    PAPERTRAIL_DB_PATH: path.join(root, 'db', 'papertrail.db'),
    PAPERTRAIL_VAULT_DIR: path.join(root, 'vault'),
    INBOX_DIR: path.join(root, 'inbox'),
    // OCR language downloads stay in the temporary folder too, never in the project.
    OCR_CACHE_DIR: path.join(root, 'ocr-cache'),
    // Empty, not unset, so a token in .env.local does not apply: Next never overrides a set value.
    PAPERTRAIL_SHARE_TOKEN: '',
    // A production server refuses requests with no token. This one listens on 127.0.0.1 only and
    // holds throwaway data, so it opts out explicitly.
    PAPERTRAIL_ALLOW_UNAUTHENTICATED: 'true',
    // Likewise empty, so a Gemini key in .env.local never makes an audit call Google. Chat then answers
    // from the vault, which keeps every audited answer deterministic and the audit offline.
    GEMINI_API_KEY: '',
    // Seed the four sample receipts in the isolated audit vault so the ask/calendar/deadline checks
    // have data to work with. This is only for the audit server; production starts empty by default.
    PAPERTRAIL_DEMO_MODE: 'true',
    NEXT_TELEMETRY_DISABLED: '1',
  };
  if (ocrDir !== null) env.OCR_LANG_PATH = ocrDir;

  const child = spawn(process.execPath, [NEXT_BIN, 'start', projectDir, '-p', String(port), '-H', '127.0.0.1'], {
    cwd: projectDir,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const log = [];
  child.stdout.on('data', (chunk) => log.push(String(chunk)));
  child.stderr.on('data', (chunk) => log.push(String(chunk)));
  const exited = new Promise((resolve) => child.once('exit', resolve));

  const url = `http://127.0.0.1:${port}`;
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      await exited;
      clearTimeout(timer);
    }
    rmSync(root, { recursive: true, force: true });
  };

  const deadline = Date.now() + 60_000;
  for (;;) {
    if (child.exitCode !== null) {
      await stop();
      throw new Error(`The server exited before it was ready:\n${log.join('')}`);
    }
    try {
      const res = await fetch(`${url}/api/vault/version`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) break;
    } catch {
      // Not listening yet.
    }
    if (Date.now() > deadline) {
      await stop();
      throw new Error(`The server did not answer within 60 s:\n${log.join('')}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  return { url, ocrDir, log, alive: () => child.exitCode === null && child.signalCode === null, stop };
}
