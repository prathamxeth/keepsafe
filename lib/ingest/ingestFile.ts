// ingestFile(): the one ingestion path. The watcher, the upload API and the email API all
// call it, so they behave the same.
//
//   size check -> hash -> duplicate lookup -> detect type -> extract -> validate
//   -> copy to the vault -> persist in one transaction
//
// It never throws for bad input. It returns an IngestResult: `rejected` (unsupported type,
// empty, or too large), `failed` (unprocessable, and quarantined), `duplicate`, `created`
// or `needs_review`. It throws only for programmer errors, such as a database error that is
// neither a lock nor a constraint failure.
import type { Database } from 'better-sqlite3';
import { MAX_INGEST_BYTES } from '../config';
import { findReceiptIdByHash } from '../db/queries';
import { getDb } from '../db/connection';
import { detectType } from '../extraction/detectType';
import { extract, type ExtractDeps, type ExtractOutcome } from '../extraction/extract';
import { validateExtraction } from '../extraction/validate';
import { sha256 as hashBytes } from './hash';
import { persistReceipt, type PersistResult } from './persistReceipt';
import { quarantine } from './quarantine';
import { docInfo, removeFromVault, storeInVault, type VaultEntry } from './vault';

export type IngestSource = 'watcher' | 'upload' | 'email' | 'seed';

/** Test seams. Production callers leave this out. */
export interface IngestDeps {
  /** OCR engine, vision provider, and threshold for extract(). */
  extract?: ExtractDeps;
  /** Where the vault copy goes. Defaults to VAULT_DIR. */
  vaultDir?: string;
  /** Watched folder, whose `.failed/` subfolder holds quarantined files. Defaults to INBOX_DIR. */
  inboxDir?: string;
  /** Waits before retry 1 and retry 2 of a transient error. Defaults to [500, 1500]. */
  retryDelaysMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

export interface IngestInput {
  bytes: Buffer;
  filename: string;
  source: IngestSource;
  sourceMeta?: {
    path?: string;
    email?: { from: string; subject: string; receivedAt?: string };
    /** Set when the document arrived through the OS share sheet or a Shortcut. Audit only. */
    share?: { from: string };
  };
  /** Injected handle. Defaults to the singleton getDb(). With one given, the singleton is never touched. */
  db?: Database;
  deps?: IngestDeps;
}

export type IngestStatus = 'created' | 'needs_review' | 'duplicate' | 'rejected' | 'failed';

export interface IngestResult {
  filename: string;
  status: IngestStatus; // rejected = unsupported type or too large; failed = unprocessable
  sha256: string | null;
  receiptId: number | null; // existing id when duplicate
  reasons: string[]; // review reasons, or the rejection/failure cause
}

export const RETRY_DELAYS_MS: readonly number[] = [500, 1500];

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function errorCode(e: unknown): string {
  return typeof e === 'object' && e !== null && 'code' in e ? String((e as { code: unknown }).code) : '';
}
const isBusy = (e: unknown): boolean => /^SQLITE_(BUSY|LOCKED)/.test(errorCode(e));
const isConstraint = (e: unknown): boolean => errorCode(e).startsWith('SQLITE_CONSTRAINT');
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export async function ingestFile(input: IngestInput): Promise<IngestResult> {
  const { bytes, filename } = input;
  const deps = input.deps ?? {};
  const delays = deps.retryDelaysMs ?? RETRY_DELAYS_MS;
  const sleep = deps.sleep ?? defaultSleep;
  const result = (status: IngestStatus, sha: string | null, receiptId: number | null, reasons: string[]): IngestResult => ({
    filename,
    status,
    sha256: sha,
    receiptId,
    reasons,
  });

  // 1. Size. Rejected files are not quarantined: the caller already has the error.
  if (bytes.length === 0) return result('rejected', null, null, ['empty_file']);
  if (bytes.length > MAX_INGEST_BYTES) return result('rejected', null, null, ['file_too_large']);

  // 2. Hash of the exact bytes, then the fast-path duplicate lookup.
  const sha = hashBytes(bytes);
  const db = input.db ?? getDb();
  const existing = findReceiptIdByHash(db, sha);
  if (existing !== null) return result('duplicate', sha, existing, []);

  // 3. Type, from the magic bytes only.
  const type = detectType(bytes);
  if (type === 'unsupported_type') return result('rejected', sha, null, ['unsupported_type']);

  const fail = (stage: string, reasons: string[]): IngestResult => {
    const all = [...reasons];
    try {
      quarantine({
        bytes,
        sha256: sha,
        filename,
        reason: reasons.join('; '),
        stage,
        inboxDir: deps.inboxDir,
        sourcePath: input.source === 'watcher' ? input.sourceMeta?.path : undefined,
        now: deps.now,
      });
    } catch (e) {
      all.push(`quarantine_failed: ${message(e)}`);
    }
    return result('failed', sha, null, all);
  };

  // 4. Extract. A worker crash is retried; anything else fails at once.
  let outcome: ExtractOutcome | { status: 'failed'; reason: string; stage: 'extract'; transient: false };
  for (let attempt = 0; ; attempt++) {
    try {
      outcome = await extract(bytes, deps.extract);
    } catch (e) {
      outcome = { status: 'failed', reason: `extract_error: ${message(e)}`, stage: 'extract', transient: false };
    }
    if (outcome.status === 'failed' && outcome.transient && attempt < delays.length) {
      await sleep(delays[attempt]);
      continue;
    }
    break;
  }
  if (outcome.status === 'rejected') return result('rejected', sha, null, [outcome.reason]);
  if (outcome.status === 'failed') return fail(outcome.stage, [outcome.reason]);

  // 5. Validate. A structural failure is quarantined and nothing is stored.
  const validated = validateExtraction(outcome.extracted);
  if (validated.status === 'failed') return fail('validate', validated.reasons);

  // 6. Copy to the vault, then persist in one transaction. A failed persist removes the copy.
  const info = docInfo(type);
  let vault: VaultEntry;
  try {
    vault = storeInVault(bytes, sha, info.ext, deps.vaultDir);
  } catch (e) {
    return fail('vault', [`vault_write_failed: ${message(e)}`]);
  }
  const removeOwnCopy = (): void => {
    // Only the call that wrote the file removes it, and never once a receipt refers to it.
    if (vault.created && findReceiptIdByHash(db, sha) === null) {
      try {
        removeFromVault(vault.path);
      } catch {
        // A leftover file is harmless: it is named by its hash and the next ingest reuses it.
      }
    }
  };

  let persisted: PersistResult | undefined;
  let persistError: unknown;
  for (let attempt = 0; ; attempt++) {
    try {
      persisted = persistReceipt(db, validated, {
        sha256: sha,
        originalFilename: filename,
        storedPath: vault.path,
        mimeType: info.mime,
        source: input.source,
        sourceMeta: {
          ...input.sourceMeta,
          extraction: {
            template: outcome.template,
            tiers: outcome.tiers,
            notes: outcome.notes,
            provenance: outcome.parsed.provenance,
          },
        },
      });
      break;
    } catch (e) {
      if (isBusy(e) && attempt < delays.length) {
        await sleep(delays[attempt]);
        continue;
      }
      persistError = e;
      break;
    }
  }

  if (persisted === undefined) {
    removeOwnCopy();
    if (isBusy(persistError) || isConstraint(persistError)) {
      return fail('persist', [`persist_failed: ${message(persistError)}`]);
    }
    throw persistError; // not bad input: a bug or a broken database
  }
  if (persisted.status === 'duplicate') {
    removeOwnCopy(); // keeps the file when the winning ingest's row exists, which it does here
    return result('duplicate', sha, persisted.receiptId, []);
  }
  return result(persisted.status, sha, persisted.receiptId, validated.receipt.review_reasons);
}
