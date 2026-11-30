'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Badge, Button, Glass, Input } from 'open-glass-ui';
import { CalendarPlus, Download, Eye, EyeOff, FileKey, IdCard, KeyRound, Lock, LoaderCircle, ShieldCheck, TriangleAlert, Upload } from 'lucide-react';
import { DOC_TYPE_LABELS, REVIEW_LABELS, type PersonalDocumentDetails } from '@/lib/documents/types';
import { validateDocumentFile, MAX_RAW_UPLOAD_BYTES } from '@/lib/documents/fileValidation';
import { PdfUnlockError, createBrowserPdfUnlocker, isPasswordProtectedPdf } from '@/lib/documents/pdfUnlock';
import { serializeSensitivePayload } from '@/lib/documents/domain';
import { encryptPayload, toBase64 } from '@/lib/security/vaultCrypto';
import { PERSONAL_DOC_TYPES, type PersonalDocType } from '@/lib/extract/personalDoc';
import { listCountryCodes } from '@/lib/countries/registry';
import { vaultSession } from '@/lib/security/vaultSession';
import { AUTO_LOCK_MS } from '@/lib/documents/types';
import { TONE_CLASSES, TONE_NAMES } from './CountdownBadge';
import { badgeTone, countdownLabel, daysLeft, todayUtc } from './badgeState';
import { formatDate } from './format';
import { apiFetch } from '@/lib/client/apiFetch';
import { useVaultUnlocked } from './useVaultSession';
import { VaultUnlockModal } from './VaultUnlockModal';
import { DOCUMENT_AAD, downloadVaultDocument, listVaultDocuments, revealVaultDocument, type ListedDocument } from './vaultDocuments';

const MAX_UPLOAD_BYTES = MAX_RAW_UPLOAD_BYTES;
const PDF_UNLOCKER = createBrowserPdfUnlocker();
const ACCEPT = '.pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg';

const UPLOAD_ERRORS: Readonly<Record<string, string>> = {
  wrong_passphrase: 'Your Vault Password no longer matches. Lock your safe and unlock it again.',
  invalid_passphrase: 'That Vault Password is not valid.',
  empty_file: 'The file is empty.',
  file_too_large: 'The file is too large.',
  unsupported_type: 'Only PDFs and photos (PNG or JPEG) can be added.',
  invalid_date: 'One of the dates is not a real calendar date.',
  expires_before_issue: 'The expiry date is before the issue date.',
  invalid_title: 'The title must be 1 to 200 characters.',
  invalid_notes: 'The notes are too long.',
  title_contains_identifier: 'The title contains the ID number. Choose a title without it.',
  invalid_holder_name: 'The holder name contains the ID number.',
};

type Notice = { tone: 'ok' | 'review' | 'error'; text: string };

const MAX_UPLOAD_LABEL = `${(MAX_UPLOAD_BYTES / (1024 * 1024)).toFixed(1)} MB`;

export const UNTITLED_DOCUMENT = 'Untitled Document';

/** Titles stored when none was typed: a document type's code or label, or a word that says nothing. */
const PLACEHOLDER_TITLES: ReadonlySet<string> = new Set([
  'document',
  'unknown',
  'unknown document',
  'untitled',
  'untitled document',
  ...PERSONAL_DOC_TYPES,
  ...Object.values(DOC_TYPE_LABELS).map((label) => label.toLowerCase()),
]);

/**
 * The title a document card shows. A title that only names a document type (what is stored when no
 * title was typed), or text that is mostly not letters or digits (what OCR leaves for an unreadable
 * scan), is shown as "Untitled Document". Display only: the stored title is never changed.
 */
export function displayDocumentTitle(title: string | null | undefined): string {
  const cleaned = (title ?? '').replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim();
  const visible = [...cleaned.replace(/\s/g, '')];
  // Marks count as readable so Devanagari and other scripts with vowel signs are never hidden.
  const readable = visible.filter((ch) => /[\p{L}\p{M}\p{N}]/u.test(ch)).length;
  if (readable === 0 || readable * 3 < visible.length * 2 || PLACEHOLDER_TITLES.has(cleaned.toLowerCase())) return UNTITLED_DOCUMENT;
  return cleaned;
}

/** The masked ID number a card shows, or null for a stored placeholder such as "[REDACTED]". */
export function displayMaskedIdentifier(masked: string | null | undefined): string | null {
  const value = masked?.trim() ?? '';
  return value === '' || /^\[[^\]]*\]$/.test(value) ? null : value;
}

function DocumentSkeleton() {
  return (
    <Glass className="panel space-y-3 p-4" aria-hidden="true">
      <div className="flex items-center gap-3">
        <span className="h-9 w-9 animate-pulse rounded-xl bg-[#9BA4B2]/25" />
        <div className="min-w-0 flex-1 space-y-2">
          <span className="block h-3 w-2/3 animate-pulse rounded bg-[#9BA4B2]/25" />
          <span className="block h-2.5 w-1/2 animate-pulse rounded bg-[#9BA4B2]/20" />
        </div>
      </div>
      <div className="flex gap-2"><span className="h-5 w-24 animate-pulse rounded-full bg-[#9BA4B2]/20" /><span className="h-5 w-20 animate-pulse rounded-full bg-[#9BA4B2]/20" /></div>
      <span className="block h-8 w-full animate-pulse rounded-xl bg-[#9BA4B2]/15" />
    </Glass>
  );
}

function DocumentLoadingSkeletons() {
  return (
    <div className="grid gap-3 sm:grid-cols-2" aria-label="Loading documents" role="status">
      <DocumentSkeleton />
      <DocumentSkeleton />
    </div>
  );
}

/** The Personal Vault tab: unlock, add an ID or policy, see what is expiring, reveal or download. */
export function PersonalVault() {
  const unlocked = useVaultUnlocked();
  const [modal, setModal] = useState(false);
  const [docs, setDocs] = useState<ListedDocument[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [holderFilter, setHolderFilter] = useState('');

  const load = useCallback(async (): Promise<void> => {
    if (!vaultSession.isUnlocked()) return;
    setLoading(true);
    setListError(null);
    try {
      // The list needs no password. The browser decrypts what it opens, with the key it unwrapped at unlock.
      const { documents } = await listVaultDocuments();
      setDocs(documents);
    } catch {
      setListError('The documents could not be loaded. Is KeepSafe still running?');
    } finally {
      setLoading(false);
    }
  }, []);

  // Unlocking loads the list. Locking, by hand or by the 15-minute timer, drops everything decrypted.
  useEffect(() => {
    if (unlocked) void load();
    else setDocs(null);
  }, [unlocked, load]);

  // Any use of the panel counts as activity and restarts the auto-lock clock.
  const touch = (): void => vaultSession.touch();
  const visibleDocs = docs === null ? null : docs.filter((doc) => holderFilter === '' || doc.holder_profile === holderFilter);

  if (!unlocked) {
    return (
      <Glass as="section" aria-labelledby="vault-title" className="panel space-y-4 p-8 text-center">
        <span className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-gradient-to-br from-[#6B9AD0] to-[#255387] text-white shadow-card">
          <Lock aria-hidden="true" className="h-6 w-6" />
        </span>
        <h2 id="vault-title" className="text-base font-semibold text-[#0F1E33]">
          Personal Vault is locked
        </h2>
        <p className="mx-auto max-w-md text-sm text-[#334A66]">
          Passports, Aadhaar, PAN, licences and policies are protected by your Vault Password. Unlock to add documents and get expiry reminders.
        </p>
        <Button type="button" variant="primary" onClick={() => setModal(true)}>
          <KeyRound aria-hidden="true" className="h-4 w-4" />
          Unlock Safe
        </Button>
        {modal && <VaultUnlockModal onClose={() => setModal(false)} />}
      </Glass>
    );
  }

  return (
    <section aria-labelledby="vault-title" className="space-y-4" onPointerDown={touch} onKeyDown={touch}>
      <div className="panel flex flex-wrap items-center justify-between gap-3 !rounded-xl px-4 py-2.5">
        <h2 id="vault-title" className="panel-title">
          <ShieldCheck aria-hidden="true" className="h-4 w-4 text-[#0A6B47]" />
          Personal Vault
          <span className="chip border-[#0E8A5B]/35 bg-[#0E8A5B]/10 text-[#0A6B47]">Unlocked</span>
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <a
            href="/api/calendar.ics?scope=documents"
            className="inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium text-[#255387] hover:bg-white/70"
          >
            <CalendarPlus aria-hidden="true" className="h-4 w-4" />
            Expiry reminders
          </a>
          <Button type="button" variant="quiet" disabled title="Changing your password is not available here yet." aria-describedby="change-password-note">
            <KeyRound aria-hidden="true" className="h-4 w-4" />
            Change Password
          </Button>
          <span id="change-password-note" className="sr-only">
            Change Password is not available yet.
          </span>
          <Button type="button" variant="quiet" onClick={() => vaultSession.lock()}>
            <Lock aria-hidden="true" className="h-4 w-4" />
            Lock Safe
          </Button>
        </div>
      </div>
      <p className="px-1 text-xs text-[#5B6E87]">
        Your safe locks itself after {AUTO_LOCK_MS / 60_000} minutes without use. Your Vault Password is only kept while this tab is open.
      </p>

      <div className="flex flex-wrap items-center gap-2 px-1">
        <label className="text-xs text-[#5B6E87]" htmlFor="holder-filter">Holder</label>
        <select id="holder-filter" value={holderFilter} onChange={(e) => setHolderFilter(e.target.value)} className="ogui-input rounded-xl py-1.5 text-xs">
          <option value="">All holders</option><option value="Self">Self</option><option value="Spouse">Spouse</option><option value="Child">Child</option><option value="Parent">Parent</option>
        </select>
        <span className="text-xs text-[#5B6E87]">{listCountryCodes().length} countries available</span>
      </div>

      <AddDocument onAdded={load} />

      {listError !== null && (
        <p role="alert" className="flex items-center gap-2 text-sm text-[#C42B45]">
          <TriangleAlert aria-hidden="true" className="h-4 w-4" />
          {listError}
        </p>
      )}
      {docs === null || loading ? (
        <DocumentLoadingSkeletons />
      ) : visibleDocs !== null && visibleDocs.length === 0 ? (
        <Glass className="panel p-8 text-center">
          <p className="text-sm text-[#334A66]">No personal documents match this holder.</p>
          <p className="mt-1 text-xs text-[#5B6E87]">Add a passport, licence, PAN, Aadhaar or insurance policy above.</p>
        </Glass>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {visibleDocs?.map((d) => (
            <li key={d.id}>
              <DocumentCard doc={d} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function AddDocument({ onAdded }: { onAdded: () => Promise<void> }) {
  const form = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  // This value is never a form field, request header, URL value, or server prop. It exists only in
  // this client component long enough for PDF.js to unlock an encrypted PDF in browser memory.
  const [pdfPassword, setPdfPassword] = useState('');

  function pdfUnlockMessage(error: unknown): string {
    if (!(error instanceof PdfUnlockError)) return 'The PDF could not be unlocked in this browser.';
    if (error.code === 'password_required') return 'This PDF is password-protected. Enter its password and try again.';
    if (error.code === 'wrong_password') return 'That PDF password did not unlock the file.';
    if (error.code === 'browser_only') return 'PDF password unlock is available only in a browser.';
    return 'The PDF could not be unlocked. Try another copy of the file.';
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const file = data.get('file');
    const dek = vaultSession.getDek();
    if (dek === null || !(file instanceof File) || file.size === 0) {
      setNotice({ tone: 'error', text: 'Unlock your safe and choose a PDF or photo.' });
      return;
    }

    setBusy(true);
    setNotice(null);
    let bytes: Uint8Array | null = null;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
      let validation = validateDocumentFile(bytes);
      if (!validation.ok) {
        setNotice({ tone: 'error', text: validation.reason === 'file_too_large' ? `This file is too large. Choose one under ${MAX_UPLOAD_LABEL}.` : 'Only PDFs and photos (PNG or JPEG) can be added.' });
        return;
      }

      if (validation.value.extension === 'pdf' && isPasswordProtectedPdf(bytes)) {
        try {
          const unlocked = await PDF_UNLOCKER.unlock(bytes, pdfPassword);
          bytes.fill(0); // discard the original encrypted-PDF copy before serializing the output.
          bytes = unlocked;
        } catch (error) {
          setNotice({ tone: 'error', text: pdfUnlockMessage(error) });
          return;
        }
        validation = validateDocumentFile(bytes);
        if (!validation.ok) {
          setNotice({ tone: 'error', text: validation.reason === 'file_too_large' ? `The unlocked PDF is too large. Choose one under ${MAX_UPLOAD_LABEL}.` : 'The unlocked PDF could not be read.' });
          return;
        }
      }

      const docType = String(data.get('doc_type') ?? 'other') === 'auto' ? 'other' : String(data.get('doc_type'));
      const expires = String(data.get('expires_on') ?? '').trim() || null;
      const reminders = String(data.get('reminder_days') ?? '90,30,7').split(',').map((x) => Number(x.trim())).filter((x) => Number.isInteger(x));
      const plaintext = serializeSensitivePayload({ version: 1, identifier: null, identifierValid: null, dateOfBirth: null, address: null, notes: null, originalFilename: null, mrz: null, bytes: toBase64(bytes) });
      const encrypted = await encryptPayload(dek, plaintext, DOCUMENT_AAD);
      plaintext.fill(0);
      const country = String(data.get('country_code') ?? 'IN');
      // Only encrypted bytes and allow-listed metadata leave this component. The PDF password and
      // original encrypted PDF are never included in this body, headers, URLs, or logs.
      const bodyInput = {
        vault_id: 'default',
        country_code: country,
        doc_type: docType,
        title: String(data.get('title') ?? '').trim() || undefined,
        holder_profile: 'Self',
        holder_name: null,
        identifier_masked: '[REDACTED]',
        encrypted_payload: toBase64(encrypted.ciphertext),
        iv: toBase64(encrypted.iv),
        mime_type: validation.value.mimeType,
        issued_on: null,
        expires_on: expires,
        reminder_days: reminders,
        needs_review: expires === null,
        review_reasons: expires === null ? ['missing_expiry'] : [],
      };
      encrypted.ciphertext.fill(0);
      encrypted.iv.fill(0);

      const res = await apiFetch('/api/documents', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(bodyInput) });
      const body = (await res.json().catch(() => null)) as { status?: string; reason?: string; review_reasons?: Array<keyof typeof REVIEW_LABELS> } | null;
      if (body?.status === 'created') setNotice({ tone: 'ok', text: 'Added to your safe.' });
      else if (body?.status === 'needs_review') setNotice({ tone: 'review', text: 'Added to your safe. It needs a quick look.' });
      else if (body?.status === 'duplicate') setNotice({ tone: 'review', text: 'This file is already in your safe.' });
      else setNotice({ tone: 'error', text: UPLOAD_ERRORS[body?.reason ?? ''] ?? 'The document could not be added.' });
      if (res.ok) {
        form.current?.reset();
        await onAdded();
      }
    } catch {
      setNotice({ tone: 'error', text: 'Could not reach the KeepSafe vault. Is it still running?' });
    } finally {
      bytes?.fill(0);
      setPdfPassword('');
      setBusy(false);
    }
  }

  const field = 'block text-xs font-medium text-[#334A66]';
  const input = '!mt-1 !w-full !rounded-xl !py-2 !text-sm';
  return (
    <Glass as="section" aria-labelledby="add-doc-title" className="panel space-y-3 p-5">
      <h3 id="add-doc-title" className="panel-title">
        <Upload aria-hidden="true" className="h-4 w-4 text-[#2F639D]" />
        Add a Document
      </h3>
      <form ref={form} onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
        <label className={`${field} sm:col-span-2`} htmlFor="doc-file">
          File (PDF or photo)
          <Input id="doc-file" name="file" type="file" accept={ACCEPT} required className={input} />
        </label>
        <label className={field} htmlFor="doc-pdf-password">
          PDF password <span className="font-normal text-[#5B6E87]">(only if the PDF has its own password)</span>
          <Input
            id="doc-pdf-password"
            type="password"
            value={pdfPassword}
            onChange={(event) => setPdfPassword(event.target.value)}
            autoComplete="current-password"
            maxLength={256}
            className={input}
          />
          <span className="mt-1 block font-normal text-[#5B6E87]">Used only in this browser and cleared after unlock.</span>
        </label>
        <label className={field} htmlFor="doc-country">
          Country
          <select id="doc-country" name="country_code" defaultValue="IN" className="ogui-input !mt-1 !w-full !rounded-xl !py-2 !text-sm">
            {listCountryCodes().map((code) => <option key={code} value={code}>{code}</option>)}
          </select>
        </label>
        <label className={field} htmlFor="doc-type">
          Type
          <select id="doc-type" name="doc_type" defaultValue="auto" className="ogui-input !mt-1 !w-full !rounded-xl !py-2 !text-sm">
            <option value="auto">Detect from the file</option>
            {PERSONAL_DOC_TYPES.map((t: PersonalDocType) => (
              <option key={t} value={t}>
                {DOC_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
        </label>
        <label className={field} htmlFor="doc-title">
          Title (optional)
          <Input id="doc-title" name="title" maxLength={200} autoComplete="off" className={input} />
        </label>
        <label className={field} htmlFor="doc-expires">
          Expiry date (only if you want to set it yourself)
          <Input id="doc-expires" name="expires_on" type="date" className={input} />
        </label>
        <label className={field} htmlFor="doc-reminders">
          Reminders, days before expiry
          <Input id="doc-reminders" name="reminder_days" placeholder="90, 30, 7" inputMode="numeric" autoComplete="off" className={input} />
        </label>
        <div className="flex items-center justify-between gap-3 sm:col-span-2">
          <p className="text-xs text-[#5B6E87]">Dates come from the document. KeepSafe never fills in a date that is missing.</p>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <FileKey aria-hidden="true" className="h-4 w-4" />}
            Add a Document
          </Button>
        </div>
      </form>
      <div aria-live="polite">
        {notice !== null && (
          <p className={`flex items-start gap-2 text-sm ${notice.tone === 'ok' ? 'text-[#0A6B47]' : notice.tone === 'review' ? 'text-[#8F5400]' : 'text-[#C42B45]'}`}>
            <TriangleAlert aria-hidden="true" className={`mt-0.5 h-4 w-4 shrink-0 ${notice.tone === 'ok' ? 'hidden' : ''}`} />
            {notice.text}
          </p>
        )}
      </div>
    </Glass>
  );
}

function ExpiryBadge({ expiresOn }: { expiresOn: string }) {
  const left = daysLeft(todayUtc(), expiresOn);
  const tone = badgeTone(left);
  const verb = left < 0 ? 'Expired' : 'Expires';
  return (
    <Badge tone={TONE_NAMES[tone]} className={`chip ${TONE_CLASSES[tone]}`} data-tone={tone} title={`${verb} ${formatDate(expiresOn)}`}>
      <ShieldCheck aria-hidden="true" className="h-3.5 w-3.5" />
      <span>{verb}</span>
      <span aria-hidden="true" className="opacity-50">
        ·
      </span>
      <span className="tabular-nums">{countdownLabel(left)}</span>
    </Badge>
  );
}

export function DocumentCard({ doc }: { doc: ListedDocument }) {
  const unlocked = useVaultUnlocked();
  const [details, setDetails] = useState<PersonalDocumentDetails | null>(null);
  const [busy, setBusy] = useState<'reveal' | 'download' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const title = displayDocumentTitle(doc.title);
  const identifier = displayMaskedIdentifier(doc.identifier_masked);

  // Decrypted details never outlive the unlocked state.
  useEffect(() => {
    if (!unlocked) setDetails(null);
  }, [unlocked]);

  /** The keys this browser holds. They exist only while the safe is unlocked, and never leave the page. */
  function keys() {
    return { passphrase: vaultSession.getPassphrase(), dek: vaultSession.getDek() };
  }

  async function reveal(): Promise<void> {
    if (details !== null) return setDetails(null);
    setBusy('reveal');
    setError(null);
    try {
      setDetails(await revealVaultDocument(doc, keys()));
      vaultSession.touch();
    } catch {
      setError('The details could not be opened.');
    } finally {
      setBusy(null);
    }
  }

  async function download(): Promise<void> {
    setBusy('download');
    setError(null);
    try {
      const file = await downloadVaultDocument(doc, keys());
      const url = URL.createObjectURL(new Blob([file.bytes as unknown as BlobPart], { type: file.mime }));
      const a = document.createElement('a');
      a.href = url;
      a.download = file.fileName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      vaultSession.touch();
    } catch {
      setError('The file could not be opened.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <Glass className={`panel h-full space-y-3 p-4 ${doc.needs_review ? '!border-[#B86B00]/35' : ''}`} data-document-id={doc.id}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-[#3B74B4]/12 text-[#255387]">
            <IdCard aria-hidden="true" className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <p className={`truncate font-semibold ${title === UNTITLED_DOCUMENT ? 'italic text-[#4E6784]' : 'text-[#0F1E33]'}`}>{title}</p>
            <p className="truncate text-sm text-[#4E6784]">
              {DOC_TYPE_LABELS[doc.doc_type]}
              {identifier !== null && <span className="ml-2 tabular-nums">{identifier}</span>}
            </p>
          </div>
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {doc.expires_on !== null ? (
          <ExpiryBadge expiresOn={doc.expires_on} />
        ) : (
          <span className="chip border-[#5B6E87]/35 bg-[#5B6E87]/10 text-[#4A5B70]">No expiry date</span>
        )}
        {doc.needs_review && (
          <Badge tone="warning" className="chip !border-[#B86B00]/35 !bg-[#B86B00]/10 !text-[#8F5400]">
            <TriangleAlert aria-hidden="true" className="h-3.5 w-3.5" />
            Needs a quick look
          </Badge>
        )}
      </div>

      {details !== null && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-xl border border-[#9BA4B2]/55 bg-white/60 p-3 text-sm">
          <Detail label="ID number" value={details.identifier} mono />
          <Detail label="Date of birth" value={details.dob === null ? null : formatDate(details.dob)} />
          <Detail label="Address" value={details.address} />
          <Detail label="Notes" value={details.notes} />
          <Detail label="File" value={details.filename} />
          {details.review_reasons.length > 0 && <Detail label="To check" value={details.review_reasons.map((r) => REVIEW_LABELS[r]).join('. ')} />}
        </dl>
      )}
      {error !== null && (
        <p role="alert" className="text-xs text-[#C42B45]">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="quiet" onClick={reveal} disabled={busy !== null} aria-pressed={details !== null}>
          {busy === 'reveal' ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : details !== null ? <EyeOff aria-hidden="true" className="h-4 w-4" /> : <Eye aria-hidden="true" className="h-4 w-4" />}
          {details !== null ? 'Hide details' : 'Show details'}
        </Button>
        <Button type="button" variant="quiet" onClick={download} disabled={busy !== null}>
          {busy === 'download' ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Download aria-hidden="true" className="h-4 w-4" />}
          Download
        </Button>
      </div>
    </Glass>
  );
}

function Detail({ label, value, mono = false }: { label: string; value: string | null; mono?: boolean }) {
  return (
    <>
      <dt className="text-xs font-medium uppercase tracking-wider text-[#5B6E87]">{label}</dt>
      <dd className={`min-w-0 break-words ${value === null ? 'italic text-[#5B6E87]' : 'text-[#172B46]'} ${mono ? 'tabular-nums' : ''}`}>{value ?? 'Not read'}</dd>
    </>
  );
}
