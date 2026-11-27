// Quarantine: a file that could not be processed goes to <inbox>/.failed/<sha8>-<filename>
// with a <sha8>-<filename>.error.json sidecar { reason, stage, at }. The folder starts with
// a dot, so the watcher ignores it and the same bad file is not retried in a loop.
import fs from 'node:fs';
import path from 'node:path';
import { INBOX_DIR } from '../config';

export interface QuarantineInput {
  bytes: Uint8Array;
  /** Lowercase hex SHA-256 of the bytes. */
  sha256: string;
  /** Name given by the caller. Untrusted: it is reduced to a safe file name. */
  filename: string;
  reason: string;
  /** Pipeline stage that failed, e.g. 'extract', 'validate', 'ocr', 'persist'. */
  stage: string;
  /** Watched folder. Defaults to INBOX_DIR. */
  inboxDir?: string;
  /**
   * The original file, for the watcher. When it is inside `inboxDir` it is moved, so it
   * is not found again on the next start. Otherwise the bytes are written.
   */
  sourcePath?: string;
  /** Clock for the sidecar timestamp. */
  now?: () => Date;
}

export interface QuarantineResult {
  path: string;
  sidecarPath: string;
  moved: boolean;
}

const MAX_NAME_LENGTH = 120;

/** Reduces an untrusted name to one path segment of safe characters. Never empty. */
export function safeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  let safe = base
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/[^\p{L}\p{N}._()\- ]/gu, '_')
    .replace(/^\.+/, '_')
    .trim();
  if (safe.length > MAX_NAME_LENGTH) {
    const ext = path.extname(safe).slice(0, 10);
    safe = safe.slice(0, MAX_NAME_LENGTH - ext.length) + ext;
  }
  return safe === '' ? 'unnamed' : safe;
}

function isInside(dir: string, file: string): boolean {
  const rel = path.relative(path.resolve(dir), path.resolve(file));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel) && !rel.split(path.sep).includes('.failed');
}

export function quarantine(input: QuarantineInput): QuarantineResult {
  const inboxDir = input.inboxDir ?? INBOX_DIR;
  const failedDir = path.join(inboxDir, '.failed');
  fs.mkdirSync(failedDir, { recursive: true });
  const name = `${input.sha256.slice(0, 8)}-${safeFilename(input.filename)}`;
  const target = path.join(failedDir, name);
  const sidecarPath = `${target}.error.json`;

  let moved = false;
  if (input.sourcePath && isInside(inboxDir, input.sourcePath) && fs.existsSync(input.sourcePath)) {
    try {
      fs.renameSync(input.sourcePath, target);
      moved = true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
      fs.copyFileSync(input.sourcePath, target);
      fs.unlinkSync(input.sourcePath);
      moved = true;
    }
  }
  if (!moved) fs.writeFileSync(target, input.bytes);

  const at = (input.now ? input.now() : new Date()).toISOString();
  fs.writeFileSync(sidecarPath, `${JSON.stringify({ reason: input.reason, stage: input.stage, at }, null, 2)}\n`);
  return { path: target, sidecarPath, moved };
}
