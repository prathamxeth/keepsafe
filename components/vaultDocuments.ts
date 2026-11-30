// Browser-side access to the Personal Vault's documents. The server returns ciphertext and public metadata only, so each
// reveal and download is decrypted here, with the document key this browser unwrapped at unlock. Documents that the
// server encrypted before browser encryption were sealed with the Vault Password, so they are opened here too.
import { apiFetch } from '@/lib/client/apiFetch';
import { isSensitivePayload } from '@/lib/documents/domain';
import {
  DOC_TYPE_LABELS,
  type DocumentBlobMime,
  type PersonalDocReviewReason,
  type PersonalDocumentDetails,
  type PersonalDocumentSummary,
} from '@/lib/documents/types';
import { decryptPayload, fromBase64, openFile, openMetadata } from '@/lib/security/vaultCrypto';
import type { FetchLike } from './vaultSafe';

/** The associated data every browser-encrypted document is sealed with. Changing it makes stored documents unreadable. */
export const DOCUMENT_AAD: Uint8Array = new TextEncoder().encode(JSON.stringify({ vaultId: 'default', purpose: 'document' }));

const LIST_ENDPOINT = '/api/documents';
const SAFE_MIME: ReadonlySet<string> = new Set(['application/pdf', 'image/png', 'image/jpeg']);
const browserFetch: FetchLike = (input, init) => apiFetch(input, init);

/** A document as the list returns it: its summary and its encrypted envelope fields. */
export interface ListedDocument extends PersonalDocumentSummary {
  mime_type: DocumentBlobMime;
  /** "payload": the ciphertext is stored with the row. "file": it is an encrypted file in storage. */
  payload_kind: 'payload' | 'file';
  /** The server-encrypted metadata envelope (JSON), or "{}" for a browser-encrypted document. */
  encrypted_metadata: string;
  /** The IV that pairs with `encrypted_metadata`, or with the stored payload. */
  iv: string;
}

/** The keys this browser holds while the vault is unlocked. Both are null while it is locked. */
export interface VaultKeys {
  passphrase: string | null;
  dek: CryptoKey | null;
}

export interface DocumentFile {
  fileName: string;
  mime: string;
  bytes: Uint8Array;
}

interface ServerMetadata {
  identifier?: unknown;
  identifier_valid?: unknown;
  dob?: unknown;
  address?: unknown;
  notes?: unknown;
  filename?: unknown;
  mime?: unknown;
  review_reasons?: unknown;
}

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** The document list: summaries and encrypted envelope fields. No passphrase is sent. */
export async function listVaultDocuments(fetcher: FetchLike = browserFetch): Promise<{ initialized: boolean; documents: ListedDocument[] }> {
  const response = await fetcher(LIST_ENDPOINT, { cache: 'no-store' });
  if (!response.ok) throw new Error(`The documents could not be loaded (${response.status}).`);
  const body = (await response.json()) as { initialized?: unknown; documents?: unknown };
  if (!Array.isArray(body.documents)) throw new Error('The document list is not valid.');
  return { initialized: body.initialized === true, documents: body.documents as ListedDocument[] };
}

async function fetchCiphertext(id: number, fetcher: FetchLike): Promise<Uint8Array> {
  const response = await fetcher(`${LIST_ENDPOINT}/${id}/file`, { cache: 'no-store' });
  if (!response.ok) throw new Error(`The stored file could not be fetched (${response.status}).`);
  return new Uint8Array(await response.arrayBuffer());
}

async function openBrowserPayload(doc: ListedDocument, keys: VaultKeys, fetcher: FetchLike) {
  if (keys.dek === null) throw new Error('The safe is locked.');
  const ciphertext = await fetchCiphertext(doc.id, fetcher);
  const plain = await decryptPayload(keys.dek, ciphertext, fromBase64(doc.iv), DOCUMENT_AAD);
  const parsed: unknown = JSON.parse(new TextDecoder().decode(plain));
  if (!isSensitivePayload(parsed)) throw new Error('The document could not be read.');
  return parsed;
}

async function openServerMetadata(doc: ListedDocument, keys: VaultKeys): Promise<ServerMetadata> {
  if (keys.passphrase === null) throw new Error('The safe is locked.');
  return openMetadata<ServerMetadata>({ passphrase: keys.passphrase, encrypted_metadata: doc.encrypted_metadata, iv: doc.iv });
}

/** The decrypted details of one document, opened with the keys this browser holds. */
export async function revealVaultDocument(doc: ListedDocument, keys: VaultKeys, fetcher: FetchLike = browserFetch): Promise<PersonalDocumentDetails> {
  if (doc.payload_kind === 'payload') {
    const sensitive = await openBrowserPayload(doc, keys, fetcher);
    return {
      identifier: sensitive.identifier,
      identifier_valid: sensitive.identifierValid,
      dob: sensitive.dateOfBirth,
      address: sensitive.address,
      notes: sensitive.notes,
      filename: sensitive.originalFilename,
      mime: doc.mime_type,
      review_reasons: [],
    };
  }
  const metadata = await openServerMetadata(doc, keys);
  return {
    identifier: text(metadata.identifier),
    identifier_valid: typeof metadata.identifier_valid === 'boolean' ? metadata.identifier_valid : null,
    dob: text(metadata.dob),
    address: text(metadata.address),
    notes: text(metadata.notes),
    filename: text(metadata.filename),
    mime: text(metadata.mime),
    review_reasons: Array.isArray(metadata.review_reasons) ? (metadata.review_reasons as PersonalDocReviewReason[]) : [],
  };
}

function fallbackName(doc: ListedDocument, mime: string): string {
  const extension = mime === 'application/pdf' ? 'pdf' : mime === 'image/png' ? 'png' : mime === 'image/jpeg' ? 'jpg' : 'bin';
  return `${DOC_TYPE_LABELS[doc.doc_type]}-${doc.id}.${extension}`;
}

/** The original file of a document, decrypted in this browser and ready to save. */
export async function downloadVaultDocument(doc: ListedDocument, keys: VaultKeys, fetcher: FetchLike = browserFetch): Promise<DocumentFile> {
  if (doc.payload_kind === 'payload') {
    const sensitive = await openBrowserPayload(doc, keys, fetcher);
    const mime = SAFE_MIME.has(doc.mime_type) ? doc.mime_type : 'application/octet-stream';
    return { fileName: sensitive.originalFilename ?? fallbackName(doc, mime), mime, bytes: fromBase64(sensitive.bytes) };
  }
  if (keys.passphrase === null) throw new Error('The safe is locked.');
  const metadata = await openServerMetadata(doc, keys);
  const bytes = await openFile({ passphrase: keys.passphrase, encrypted_metadata: doc.encrypted_metadata, file: await fetchCiphertext(doc.id, fetcher) });
  const declared = text(metadata.mime);
  const mime = declared !== null && SAFE_MIME.has(declared) ? declared : 'application/octet-stream';
  return { fileName: text(metadata.filename) ?? fallbackName(doc, mime), mime, bytes };
}
