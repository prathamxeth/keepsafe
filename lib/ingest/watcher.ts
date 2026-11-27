// The inbox watcher used by the Next.js instrumentation hook.
//
// Files remain in the inbox after a successful ingest. Content-hash deduplication makes
// startup scans and watcher restarts idempotent. Failed watcher files are moved by
// ingestFile() to inbox/.failed, which the ignored matcher never scans.
import fs from 'node:fs/promises';
import path from 'node:path';
import { watch, type FSWatcher } from 'chokidar';
import type { Database } from 'better-sqlite3';
import { INBOX_DIR } from '../config';
import { ingestFile, type IngestDeps, type IngestResult } from './ingestFile';

const ACCEPTED_EXTENSIONS = new Set(['.pdf', '.png', '.jpg', '.jpeg']);
const TEMP_SUFFIX_RE = /(~|\.(tmp|part|crdownload|swp))$/i;

export interface WatcherOptions {
  /** Watched directory. Defaults to ./inbox-drop. */
  watchDir?: string;
  /** Injected database for tests. When omitted, ingestFile uses the singleton database. */
  db?: Database;
  /** Test seams forwarded to ingestFile (vault and inbox folders, OCR stubs, retry delays). */
  deps?: IngestDeps;
  /** Receives watcher messages. The default is quiet because this runs inside Next.js. */
  logger?: (message: string, error?: unknown) => void;
}

export interface WatcherInstance extends FSWatcher {
  /** Resolves after the serial ingestion queue has drained. Useful for tests and shutdown. */
  drain(): Promise<void>;
}

type WatcherGlobal = typeof globalThis & { __papertrailWatcher?: WatcherInstance };

function ignored(filePath: string): boolean {
  const base = path.basename(filePath);
  return base.startsWith('.') || TEMP_SUFFIX_RE.test(base);
}

function accepted(filePath: string): boolean {
  return ACCEPTED_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

/**
 * Starts the singleton inbox watcher. A second call returns the existing instance, including
 * when a caller supplies a different directory. This prevents Next.js dev reloads from
 * opening multiple watchers in one process.
 */
export function startWatcher(options: WatcherOptions = {}): WatcherInstance {
  const globals = globalThis as WatcherGlobal;
  if (globals.__papertrailWatcher && !globals.__papertrailWatcher.closed) {
    return globals.__papertrailWatcher;
  }

  const watchDir = options.watchDir ?? INBOX_DIR;
  const logger = options.logger ?? (() => undefined);
  let queue: Promise<void> = Promise.resolve();

  const enqueue = (filePath: string): void => {
    const job = queue
      .catch(() => undefined)
      .then(async () => {
        let bytes: Buffer;
        try {
          bytes = await fs.readFile(filePath);
        } catch (error) {
          // A file can disappear between chokidar's event and this read. That is normal.
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') logger(`Cannot read ${filePath}`, error);
          return;
        }
        try {
          const result: IngestResult = await ingestFile({
            bytes,
            filename: path.basename(filePath),
            source: 'watcher',
            sourceMeta: { path: filePath },
            db: options.db,
            deps: { inboxDir: watchDir, ...options.deps },
          });
          logger(`${path.basename(filePath)}: ${result.status}${result.receiptId === null ? '' : ` #${result.receiptId}`}`);
        } catch (error) {
          // Bad input is represented by IngestResult. This catches only unexpected programmer
          // or database failures, so one file cannot stop the serial queue.
          logger(`Ingest failed for ${filePath}`, error);
        }
      });
    queue = job.catch(() => undefined);
  };

  const watcher = watch(watchDir, {
    persistent: true,
    ignoreInitial: false,
    depth: 0,
    awaitWriteFinish: { stabilityThreshold: 500, pollInterval: 100 },
    ignored,
  }) as WatcherInstance;

  watcher.drain = async (): Promise<void> => {
    await queue;
  };
  watcher.on('add', (filePath) => {
    if (accepted(filePath)) enqueue(filePath);
    else logger(`Ignoring unsupported extension: ${filePath}`);
  });
  watcher.on('error', (error) => logger('Inbox watcher error', error));

  const onSignal = (): void => {
    void watcher.close();
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  const close = watcher.close.bind(watcher);
  let closing = false;
  watcher.close = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    if (globals.__papertrailWatcher === watcher) delete globals.__papertrailWatcher;
    await close();
  };

  globals.__papertrailWatcher = watcher;
  return watcher;
}

export { ACCEPTED_EXTENSIONS, TEMP_SUFFIX_RE, ignored };
