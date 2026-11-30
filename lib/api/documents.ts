// Logic of the /api/documents routes. It lives here because a Next.js route file may only export
// GET, POST and similar names. `store` and `readText` are injectable for tests.
//
// Passphrase transport: a multipart field (upload), a JSON body (reveal, download), or the
// `X-Vault-Passphrase` header as base64 (list). It is never put in a URL, never logged, and never
// echoed back. Every response is `Cache-Control: no-store`.
import { z } from 'zod';
import { MAX_ENCRYPTED_PAYLOAD_BYTES, MAX_RAW_UPLOAD_BYTES } from '../documents/fileValidation';
import { listCountryCodes } from '../countries/registry';
import { normalizeHolderProfile } from '../documents/domain';
import { readEncryptedBlob, sha256Hex } from '../documents/blob';
import { readStoredEnvelope } from '../documents/envelope';
import { readDocumentText } from '../documents/readText';
import {
  createDocument,
  isVaultInitialized,
  listDocumentEnvelopes,
  listDocuments,
  readDocumentFile,
  revealDocument,
  type DocumentOverrides,
} from '../documents/service';
import { openDocumentStore, type SqlStore } from '../documents/store';
import { validateReminderDays } from '../documents/types';
import { parseDateOnly } from '../deadlines';
import { PERSONAL_DOC_TYPES, type PersonalDocType } from '../extract/personalDoc';
import { MAX_INGEST_BYTES } from '../config';
import { JSON_ENVELOPE_ALLOWANCE_BYTES, readJsonWithLimit } from './bodyLimit';
import { rejectCrossOrigin } from './origin';
import { rejectPassphraseHeader } from './passphraseGuard';

export interface DocumentDeps {
  store?: SqlStore;
  readText?: (bytes: Uint8Array) => Promise<string | null>;
}

const json = (body: unknown, status: number): Response => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const invalid = (): Response => json({ error: 'invalid_request' }, 400);
const locked = (): Response => json({ error: 'vault_locked' }, 401);
const wrong = (): Response => json({ error: 'wrong_passphrase' }, 401);
const badPassphrase = (): Response => json({ error: 'invalid_passphrase' }, 400);

const storeOf = (deps: DocumentDeps): Promise<SqlStore> => (deps.store ? Promise.resolve(deps.store) : openDocumentStore());

const PassphraseBody = z.strictObject({ passphrase: z.string().min(1).max(1024) });

async function passphraseFromJson(request: Request): Promise<string | null> {
  try {
    const parsed = PassphraseBody.safeParse(await request.json());
    return parsed.success ? parsed.data.passphrase : null;
  } catch {
    return null;
  }
}

/** GET /api/documents/unlock: whether a passphrase has been set yet. */
export async function handleVaultStatus(deps: DocumentDeps = {}): Promise<Response> {
  const store = await storeOf(deps);
  try {
    const envelope = await store.first<Record<string, unknown>>('SELECT vault_id, crypto_version, kdf, iterations, salt_b64, wrap_iv_b64, wrapped_dek_b64, canary_iv_b64, canary_b64, created_at, updated_at FROM vault_envelopes LIMIT 1');
    if (envelope !== null) return json({ initialized: true, envelope }, 200);
  } catch { /* A pre-Wave-3 database has no envelope table; report its safe empty state. */ }
  return json({ initialized: await isVaultInitialized(store) }, 200);
}

/**
 * GET /api/documents: the metadata envelope of every document, for the browser to display or decrypt. No passphrase
 * is needed. The list carries no key material, and the masked identifier is the most it shows.
 */
export async function handleListDocuments(request: Request, deps: DocumentDeps = {}): Promise<Response> {
  const cross = rejectCrossOrigin(request);
  if (cross !== null) return cross;
  const forbidden = rejectPassphraseHeader(request);
  if (forbidden !== null) return forbidden;
  const holderParam = new URL(request.url).searchParams.get('holder');
  const holder = holderParam === null ? undefined : normalizeHolderProfile(holderParam);
  if (holderParam !== null && holder === null) return invalid();
  const store = await storeOf(deps);
  const initialized = (await readStoredEnvelope(store)) !== null || (await isVaultInitialized(store));
  return json({ initialized, documents: await listDocumentEnvelopes(store, holder ?? undefined) }, 200);
}

const field = (form: FormData, name: string): string | undefined => {
  const v = form.get(name);
  return typeof v === 'string' && v.trim() !== '' ? v : undefined;
};

type Parsed<T> = { ok: true; value: T } | { ok: false };

function parseOverrides(form: FormData): Parsed<DocumentOverrides> {
  const out: DocumentOverrides = {};
  const type = field(form, 'doc_type');
  if (type !== undefined && type !== 'auto') {
    if (!PERSONAL_DOC_TYPES.includes(type as PersonalDocType)) return { ok: false };
    out.doc_type = type as PersonalDocType;
  }
  for (const key of ['issued_on', 'expires_on'] as const) {
    const v = field(form, key);
    if (v !== undefined) {
      if (parseDateOnly(v) === null) return { ok: false };
      out[key] = v;
    }
  }
  for (const key of ['title', 'holder_name', 'notes'] as const) {
    const v = field(form, key);
    if (v !== undefined) out[key] = v;
  }
  const reminders = field(form, 'reminder_days');
  if (reminders !== undefined) {
    const days = validateReminderDays(reminders.split(',').map((s) => (/^\d{1,3}$/.test(s.trim()) ? Number(s.trim()) : NaN)));
    if (days === null) return { ok: false };
    out.reminder_days = days;
  }
  return { ok: true, value: out };
}

const REJECT_STATUS: Readonly<Record<string, number>> = {
  invalid_passphrase: 400,
  wrong_passphrase: 401,
  file_too_large: 413,
  unsupported_type: 415,
};

/**
 * Longest `encrypted_payload` string accepted, in base64 characters. It is a coarse ceiling that
 * rejects a huge string before decodeBase64() allocates memory for it. The exact limit
 * (MAX_ENCRYPTED_PAYLOAD_BYTES) is still checked on the decoded bytes below.
 */
const MAX_ENCRYPTED_PAYLOAD_BASE64_CHARS = 15_000_000;

const EncryptedDocumentBody = z.strictObject({
  vault_id: z.string().min(1).max(128), country_code: z.string().regex(/^[A-Z]{2}$/),
  doc_type: z.string().min(1).max(64), holder_profile: z.string().min(1).max(108), holder_name: z.string().max(200).nullable(),
  title: z.string().min(1).max(200).optional(), identifier_masked: z.string().max(40), encrypted_payload: z.string().max(MAX_ENCRYPTED_PAYLOAD_BASE64_CHARS), iv: z.string(),
  mime_type: z.enum(['application/pdf', 'image/png', 'image/jpeg']), issued_on: z.string().nullable(), expires_on: z.string().nullable(),
  reminder_days: z.array(z.number().int().min(0).max(365)).max(8), needs_review: z.boolean(), review_reasons: z.array(z.string()).max(20),
});
function decodeBase64(value: string): Uint8Array | null { try { if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) return null; const binary = atob(value); return Uint8Array.from(binary, (c) => c.charCodeAt(0)); } catch { return null; } }

/** JSON encrypted-payload contract used by the browser vault. It never accepts a passphrase or raw file. */
export async function handleCreateEncryptedDocument(request: Request, deps: DocumentDeps = {}): Promise<Response> {
  const cross = rejectCrossOrigin(request); if (cross !== null) return cross;
  // Cut the stream off first: zod's .max() only runs after the whole body is parsed into memory.
  const read = await readJsonWithLimit(request, MAX_ENCRYPTED_PAYLOAD_BASE64_CHARS + JSON_ENVELOPE_ALLOWANCE_BYTES);
  if (!read.ok) return read.reason === 'too_large' ? json({ error: 'body_too_large' }, 413) : invalid();
  const parsed = EncryptedDocumentBody.safeParse(read.value); if (!parsed.success) return invalid();
  const body = parsed.data; if (!listCountryCodes().includes(body.country_code)) return invalid(); const holder = normalizeHolderProfile(body.holder_profile);
  if (holder === null || /\d{5}/.test(body.identifier_masked)) return invalid();
  const payload = decodeBase64(body.encrypted_payload); const iv = decodeBase64(body.iv);
  if (payload === null || iv === null || iv.length !== 12 || payload.length < 28 || payload.length > MAX_ENCRYPTED_PAYLOAD_BYTES || payload.length - 28 > MAX_RAW_UPLOAD_BYTES) return json({ error: 'invalid_payload' }, 400);
  for (const date of [body.issued_on, body.expires_on]) if (date !== null && parseDateOnly(date) === null) return invalid();
  const store = await storeOf(deps); const sha = await sha256Hex(payload);
  const existing = await store.first<{ id: number }>('SELECT id FROM personal_documents WHERE sha256 = ?', [sha]);
  if (existing !== null) return json({ status: 'duplicate', id: existing.id }, 200);
  const inserted = await store.run(`INSERT INTO personal_documents
    (vault_id, country_code, doc_type, title, holder_name, holder_profile, identifier_masked, encrypted_metadata, encrypted_payload, iv, mime_type, issued_on, expires_on, reminder_days_json, stored_path, sha256, needs_review, review_reasons)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [body.vault_id, body.country_code, body.doc_type, body.title ?? body.doc_type, body.holder_name, holder, body.identifier_masked, '{}', payload, btoa(String.fromCharCode(...iv)), body.mime_type, body.issued_on, body.expires_on, JSON.stringify(body.reminder_days), 'encrypted-payload', sha, body.needs_review ? 1 : 0, JSON.stringify(body.review_reasons)]);
  return json({ status: body.needs_review ? 'needs_review' : 'created', id: inserted.lastId, review_reasons: body.review_reasons }, 201);
}


export async function handleCreateDocument(request: Request, deps: DocumentDeps = {}): Promise<Response> {
  const cross = rejectCrossOrigin(request);
  if (cross !== null) return cross;
  if ((request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) return handleCreateEncryptedDocument(request, deps);
  if (!/^multipart\/form-data\s*;/i.test(request.headers.get('content-type') ?? '')) return invalid();
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    const length = Number(request.headers.get('content-length'));
    return Number.isFinite(length) && length > MAX_INGEST_BYTES * 2 ? json({ error: 'body_too_large' }, 413) : invalid();
  }
  const file = form.get('file');
  const passphrase = form.get('passphrase');
  if (!(file instanceof File) || typeof passphrase !== 'string') return invalid();
  const overrides = parseOverrides(form);
  if (!overrides.ok) return invalid();

  const bytes = new Uint8Array(await file.arrayBuffer());
  const text = await (deps.readText ?? readDocumentText)(bytes);
  const result = await createDocument(await storeOf(deps), { bytes, filename: file.name || 'document', passphrase, text, overrides: overrides.value });
  if (result.status === 'rejected') return json({ status: 'rejected', reason: result.reason }, REJECT_STATUS[result.reason] ?? 422);
  if (result.status === 'duplicate') return json({ status: 'duplicate', id: result.id }, 200);
  return json({ status: result.status, id: result.id, review_reasons: result.review_reasons }, 201);
}

const ID_RE = /^[1-9][0-9]{0,15}$/;

/** POST /api/documents/[id] {passphrase}: the decrypted details of one document. */
export async function handleRevealDocument(request: Request, idParam: string, deps: DocumentDeps = {}): Promise<Response> {
  const cross = rejectCrossOrigin(request);
  if (cross !== null) return cross;
  const forbidden = rejectPassphraseHeader(request);
  if (forbidden !== null) return forbidden;
  if (!ID_RE.test(idParam)) return invalid();
  const passphrase = await passphraseFromJson(request);
  if (passphrase === null) return invalid();
  const result = await revealDocument(await storeOf(deps), Number(idParam), passphrase);
  if (result.status === 'ok') return json({ document: result.document, details: result.details }, 200);
  if (result.status === 'invalid_passphrase') return badPassphrase();
  if (result.status === 'wrong_passphrase') return wrong();
  return json({ error: 'not_found' }, 404);
}

/** A stored BLOB as bytes: a Buffer locally, an ArrayBuffer on D1. */
function blobBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  throw new TypeError('stored ciphertext is not binary data');
}

/**
 * GET /api/documents/[id]/file: the encrypted bytes only, whichever storage the document uses. The browser decrypts
 * them with the key it unwrapped locally, so no request carries a passphrase and no plain file leaves the server.
 */
export async function handleEncryptedDocumentFile(request: Request, idParam: string, deps: DocumentDeps = {}): Promise<Response> {
  const cross = rejectCrossOrigin(request);
  if (cross !== null) return cross;
  const forbidden = rejectPassphraseHeader(request);
  if (forbidden !== null) return forbidden;
  if (!ID_RE.test(idParam)) return invalid();
  const row = await (await storeOf(deps)).first<{ encrypted_payload: unknown; stored_path: string }>(
    'SELECT encrypted_payload, stored_path FROM personal_documents WHERE id = ?',
    [Number(idParam)],
  );
  if (row === null) return json({ error: 'not_found' }, 404);
  const bytes = row.encrypted_payload === null ? await readEncryptedBlob(row.stored_path) : blobBytes(row.encrypted_payload);
  if (bytes === null) return json({ error: 'file_missing' }, 404);
  return new Response(bytes as unknown as BodyInit, {
    status: 200,
    headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}


export function safeDownloadName(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9._ -]/g, '_').replace(/^\.+/, '').slice(0, 100).trim();
  return cleaned === '' ? 'document' : cleaned;
}

/** POST /api/documents/[id]/file {passphrase}: the decrypted original file, as a download. */
export async function handleDocumentFile(request: Request, idParam: string, deps: DocumentDeps = {}): Promise<Response> {
  const cross = rejectCrossOrigin(request);
  if (cross !== null) return cross;
  const forbidden = rejectPassphraseHeader(request);
  if (forbidden !== null) return forbidden;
  if (!ID_RE.test(idParam)) return invalid();
  const passphrase = await passphraseFromJson(request);
  if (passphrase === null) return invalid();
  const result = await readDocumentFile(await storeOf(deps), Number(idParam), passphrase);
  if (result.status === 'ok') {
    return new Response(result.bytes as unknown as BodyInit, {
      status: 200,
      headers: {
        'Content-Type': result.mime,
        'Content-Disposition': `attachment; filename="${safeDownloadName(result.filename)}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }
  if (result.status === 'invalid_passphrase') return badPassphrase();
  if (result.status === 'wrong_passphrase') return wrong();
  return json({ error: result.status === 'file_missing' ? 'file_missing' : 'not_found' }, 404);
}
