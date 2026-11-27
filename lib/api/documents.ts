// Logic of the /api/documents routes. It lives here because a Next.js route file may only export
// GET, POST and similar names. `store` and `readText` are injectable for tests.
//
// Passphrase transport: a multipart field (upload), a JSON body (unlock, reveal, download), or the
// `X-Vault-Passphrase` header as base64 (list). It is never put in a URL, never logged, and never
// echoed back. Every response is `Cache-Control: no-store`.
import { z } from 'zod';
import { readDocumentText } from '../documents/readText';
import { readPassphraseHeader } from '../documents/ask';
import {
  checkVaultPassphrase,
  createDocument,
  isVaultInitialized,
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
import { rejectCrossOrigin } from './origin';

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
  return json({ initialized: await isVaultInitialized(await storeOf(deps)) }, 200);
}

/** POST /api/documents/unlock {passphrase}: 200 when it opens the vault, or the vault is still empty. */
export async function handleUnlock(request: Request, deps: DocumentDeps = {}): Promise<Response> {
  const cross = rejectCrossOrigin(request);
  if (cross !== null) return cross;
  const passphrase = await passphraseFromJson(request);
  if (passphrase === null) return invalid();
  const check = await checkVaultPassphrase(await storeOf(deps), passphrase);
  if (check === 'invalid') return badPassphrase();
  if (check === 'wrong') return wrong();
  return json({ status: 'unlocked', initialized: check === 'ok' }, 200);
}

/** GET /api/documents, with `X-Vault-Passphrase`. Summaries only: the masked identifier at most. */
export async function handleListDocuments(request: Request, deps: DocumentDeps = {}): Promise<Response> {
  const passphrase = readPassphraseHeader(request.headers);
  if (passphrase === null) return locked();
  const store = await storeOf(deps);
  const check = await checkVaultPassphrase(store, passphrase);
  if (check === 'invalid') return badPassphrase();
  if (check === 'wrong') return wrong();
  return json({ initialized: check === 'ok', documents: check === 'ok' ? await listDocuments(store) : [] }, 200);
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

/** POST /api/documents (multipart: file, passphrase, optional overrides). */
export async function handleCreateDocument(request: Request, deps: DocumentDeps = {}): Promise<Response> {
  const cross = rejectCrossOrigin(request);
  if (cross !== null) return cross;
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
  if (!ID_RE.test(idParam)) return invalid();
  const passphrase = await passphraseFromJson(request);
  if (passphrase === null) return invalid();
  const result = await revealDocument(await storeOf(deps), Number(idParam), passphrase);
  if (result.status === 'ok') return json({ document: result.document, details: result.details }, 200);
  if (result.status === 'invalid_passphrase') return badPassphrase();
  if (result.status === 'wrong_passphrase') return wrong();
  return json({ error: 'not_found' }, 404);
}

/** A file name that is safe inside a Content-Disposition header. */
export function safeDownloadName(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9._ -]/g, '_').replace(/^\.+/, '').slice(0, 100).trim();
  return cleaned === '' ? 'document' : cleaned;
}

/** POST /api/documents/[id]/file {passphrase}: the decrypted original file, as a download. */
export async function handleDocumentFile(request: Request, idParam: string, deps: DocumentDeps = {}): Promise<Response> {
  const cross = rejectCrossOrigin(request);
  if (cross !== null) return cross;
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
