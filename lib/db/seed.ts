// First-launch sample data (design: Seeding, Seed data note).
//
// When `receipts` is empty, the four seed documents go through the same deterministic pipeline as
// a real ingest: type detection, normalization, the template registry, validation, a vault copy,
// and persistReceipt() with source = 'seed'. Deadlines and price-hike detection therefore come from
// the real code paths, not from hand-set flags.
//
// The whole seed is one transaction, so it is all or nothing. A partial seed would leave rows in
// `receipts`, and the seed never runs again once rows exist. Emptiness is checked again under the
// write lock, so two processes starting together cannot both seed.
import type { Database } from 'better-sqlite3';
import { detectType } from '../extraction/detectType';
import { extractText, type ExtractOk } from '../extraction/extract';
import { normalizeTextDocument } from '../extraction/normalizeText';
import { validateExtraction } from '../extraction/validate';
import { sha256 } from '../ingest/hash';
import { persistReceipt, type ValidatedReceipt } from '../ingest/persistReceipt';
import { docInfo, removeFromVault, storeInVault, type VaultEntry } from '../ingest/vault';
import { findReceiptIdByHash } from './queries';
import { SEED_DOCUMENTS, type SeedName } from './seedDocuments';

export interface SeedOptions {
  /** Where the vault copies go. Defaults to VAULT_DIR. */
  vaultDir?: string;
}

export interface SeedResult {
  seeded: boolean;
  /** Receipt ids in insert order, empty when nothing was seeded. */
  receiptIds: number[];
}

interface PreparedDocument {
  name: SeedName;
  bytes: Buffer;
  sha: string;
  validated: ValidatedReceipt;
  outcome: ExtractOk;
}

function hasReceipts(db: Database): boolean {
  return db.prepare('SELECT 1 FROM receipts LIMIT 1').get() !== undefined;
}

/** Parses and validates every document before anything is written. Throws on a broken document. */
function prepareDocuments(): PreparedDocument[] {
  return SEED_DOCUMENTS.map((doc) => {
    const bytes = Buffer.from(doc.text, 'utf8');
    if (detectType(bytes) !== 'text') throw new Error(`seed document ${doc.name} is not plain text`);
    const outcome = extractText(normalizeTextDocument(bytes, 'text'), 'text');
    const validated = validateExtraction(outcome.extracted);
    if (validated.status !== 'ok') {
      throw new Error(`seed document ${doc.name} failed validation: ${validated.reasons.join('; ')}`);
    }
    return { name: doc.name, bytes, sha: sha256(bytes), validated, outcome };
  });
}

/**
 * Seeds an empty vault. Does nothing when `receipts` has any row. Only getDb() calls this in the
 * app; tests call it directly on a freshDb() handle. Throws when a document fails validation or
 * the transaction fails, after removing the vault copies this call wrote.
 */
export function seedVault(db: Database, options: SeedOptions = {}): SeedResult {
  const skipped: SeedResult = { seeded: false, receiptIds: [] };
  if (hasReceipts(db)) return skipped;

  const docs = prepareDocuments();
  const { ext, mime } = docInfo('text');
  const copies: VaultEntry[] = [];

  // Only a copy this call created is removed, and never one that a stored receipt refers to (the
  // same bytes may already belong to a seed another process committed).
  const removeOwnCopies = (): void => {
    copies.forEach((copy, i) => {
      try {
        if (copy.created && findReceiptIdByHash(db, docs[i].sha) === null) removeFromVault(copy.path);
      } catch {
        // A leftover file is harmless: it is named by its hash and the next seed reuses it.
      }
    });
  };

  try {
    for (const doc of docs) copies.push(storeInVault(doc.bytes, doc.sha, ext, options.vaultDir));

    const ids = db
      .transaction((): number[] | null => {
        if (hasReceipts(db)) return null; // seeded or ingested since the check above
        return docs.map((doc, i) => {
          const result = persistReceipt(db, doc.validated, {
            sha256: doc.sha,
            originalFilename: `${doc.name}.txt`,
            storedPath: copies[i].path,
            mimeType: mime,
            source: 'seed',
            sourceMeta: {
              seed: doc.name,
              extraction: {
                template: doc.outcome.template,
                tiers: doc.outcome.tiers,
                notes: doc.outcome.notes,
                provenance: doc.outcome.parsed.provenance,
              },
            },
          });
          // `receipts` is empty inside this transaction, so a duplicate means a bug.
          if (result.status === 'duplicate') throw new Error(`seed document ${doc.name} is already stored`);
          return result.receiptId;
        });
      })
      .immediate();

    if (ids === null) {
      removeOwnCopies();
      return skipped;
    }
    return { seeded: true, receiptIds: ids };
  } catch (err) {
    removeOwnCopies();
    throw err;
  }
}
