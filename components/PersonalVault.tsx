'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Badge, Button, Glass, Input } from 'open-glass-ui';
import { CalendarPlus, Download, Eye, EyeOff, FileKey, IdCard, KeyRound, Lock, LoaderCircle, ShieldCheck, TriangleAlert, Upload } from 'lucide-react';
import { DOC_TYPE_LABELS, REVIEW_LABELS, type PersonalDocumentDetails, type PersonalDocumentSummary } from '@/lib/documents/types';
import { encodePassphraseHeader } from '@/lib/documents/passphraseHeader';
import { PERSONAL_DOC_TYPES, type PersonalDocType } from '@/lib/extract/personalDoc';
import { vaultSession } from '@/lib/security/vaultSession';
import { AUTO_LOCK_MS } from '@/lib/documents/types';
import { TONE_CLASSES, TONE_NAMES } from './CountdownBadge';
import { badgeTone, countdownLabel, daysLeft, todayUtc } from './badgeState';
import { formatDate } from './format';
import { useVaultUnlocked } from './useVaultSession';
import { VaultUnlockModal } from './VaultUnlockModal';

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const ACCEPT = '.pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg';

const UPLOAD_ERRORS: Readonly<Record<string, string>> = {
  wrong_passphrase: 'The passphrase no longer matches. Lock and unlock the vault again.',
  invalid_passphrase: 'The passphrase is not valid.',
  empty_file: 'The file is empty.',
  file_too_large: 'The file is too large.',
  unsupported_type: 'Only PDF, PNG and JPEG files can be added.',
  invalid_date: 'One of the dates is not a real calendar date.',
  expires_before_issue: 'The expiry date is before the issue date.',
  invalid_title: 'The title must be 1 to 200 characters.',
  invalid_notes: 'The notes are too long.',
  title_contains_identifier: 'The title contains the ID number. Choose a title without it.',
  invalid_holder_name: 'The holder name contains the ID number.',
};

type Notice = { tone: 'ok' | 'review' | 'error'; text: string };

/** The Personal Vault tab: unlock, add an ID or policy, see what is expiring, reveal or download. */
export function PersonalVault() {
  const unlocked = useVaultUnlocked();
  const [modal, setModal] = useState(false);
  const [docs, setDocs] = useState<PersonalDocumentSummary[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const header = useCallback((): Record<string, string> => {
    const p = vaultSession.getPassphrase();
    return p === null ? {} : { 'X-Vault-Passphrase': encodePassphraseHeader(p) };
  }, []);

  const load = useCallback(async (): Promise<void> => {
    if (!vaultSession.isUnlocked()) return;
    setLoading(true);
    setListError(null);
    try {
      const res = await fetch('/api/documents', { headers: header(), cache: 'no-store' });
      if (res.status === 401) {
        vaultSession.lock();
        return;
      }
      const body = (await res.json().catch(() => null)) as { documents?: PersonalDocumentSummary[] } | null;
      if (!res.ok || !Array.isArray(body?.documents)) setListError('The documents could not be loaded.');
      else setDocs(body.documents);
    } catch {
      setListError('Could not reach the vault. Is PaperTrail still running?');
    } finally {
      setLoading(false);
    }
  }, [header]);

  // Unlocking loads the list. Locking, by hand or by the 15-minute timer, drops everything decrypted.
  useEffect(() => {
    if (unlocked) void load();
    else setDocs(null);
  }, [unlocked, load]);

  // Any use of the panel counts as activity and restarts the auto-lock clock.
  const touch = (): void => vaultSession.touch();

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
          Passports, Aadhaar, PAN, licences and policies are encrypted with your passphrase. Unlock to add documents and get expiry reminders.
        </p>
        <Button type="button" variant="primary" onClick={() => setModal(true)}>
          <KeyRound aria-hidden="true" className="h-4 w-4" />
          Unlock vault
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
            Expiry reminders (.ics)
          </a>
          <Button type="button" variant="quiet" onClick={() => vaultSession.lock()}>
            <Lock aria-hidden="true" className="h-4 w-4" />
            Lock now
          </Button>
        </div>
      </div>
      <p className="px-1 text-xs text-[#5B6E87]">Locks itself after {AUTO_LOCK_MS / 60_000} minutes without use. The passphrase is kept in this tab&apos;s memory only.</p>

      <AddDocument onAdded={load} />

      {listError !== null && (
        <p role="alert" className="flex items-center gap-2 text-sm text-[#C42B45]">
          <TriangleAlert aria-hidden="true" className="h-4 w-4" />
          {listError}
        </p>
      )}
      {docs === null || loading ? (
        <p className="flex items-center gap-2 text-sm text-[#4E6784]">
          <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" />
          Loading documents
        </p>
      ) : docs.length === 0 ? (
        <Glass className="panel p-8 text-center">
          <p className="text-sm text-[#334A66]">No personal documents yet.</p>
          <p className="mt-1 text-xs text-[#5B6E87]">Add a passport, licence, PAN, Aadhaar or insurance policy above.</p>
        </Glass>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {docs.map((d) => (
            <li key={d.id}>
              <DocumentCard doc={d} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function AddDocument({ onAdded }: { onAdded: () => Promise<void> }) {
  const form = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy) return;
    const passphrase = vaultSession.getPassphrase();
    const data = new FormData(event.currentTarget);
    const file = data.get('file');
    if (passphrase === null || !(file instanceof File) || file.size === 0) {
      setNotice({ tone: 'error', text: 'Choose a PDF, PNG or JPEG file.' });
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setNotice({ tone: 'error', text: 'The file is larger than 10 MB.' });
      return;
    }
    // Empty optional fields are not sent, so the server reads them from the document instead.
    for (const [key, value] of [...data.entries()]) if (typeof value === 'string' && value.trim() === '') data.delete(key);
    data.set('passphrase', passphrase);
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch('/api/documents', { method: 'POST', body: data });
      const body = (await res.json().catch(() => null)) as { status?: string; reason?: string; review_reasons?: Array<keyof typeof REVIEW_LABELS> } | null;
      if (res.status === 401) {
        vaultSession.lock();
        return;
      }
      if (body?.status === 'created') setNotice({ tone: 'ok', text: 'Added and encrypted.' });
      else if (body?.status === 'needs_review') {
        const why = (body.review_reasons ?? []).map((r) => REVIEW_LABELS[r]).filter(Boolean).join('. ');
        setNotice({ tone: 'review', text: `Added and encrypted, but it needs review. ${why}.` });
      } else if (body?.status === 'duplicate') setNotice({ tone: 'review', text: 'This file is already in the vault.' });
      else setNotice({ tone: 'error', text: UPLOAD_ERRORS[body?.reason ?? ''] ?? 'The document could not be added.' });
      if (res.ok) {
        form.current?.reset();
        await onAdded();
      }
    } catch {
      setNotice({ tone: 'error', text: 'Could not reach the vault. Is PaperTrail still running?' });
    } finally {
      setBusy(false);
    }
  }

  const field = 'block text-xs font-medium text-[#334A66]';
  const input = '!mt-1 !w-full !rounded-xl !py-2 !text-sm';
  return (
    <Glass as="section" aria-labelledby="add-doc-title" className="panel space-y-3 p-5">
      <h3 id="add-doc-title" className="panel-title">
        <Upload aria-hidden="true" className="h-4 w-4 text-[#2F639D]" />
        Add a document
      </h3>
      <form ref={form} onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
        <label className={`${field} sm:col-span-2`} htmlFor="doc-file">
          File (PDF, PNG or JPEG)
          <Input id="doc-file" name="file" type="file" accept={ACCEPT} required className={input} />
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
          <p className="text-xs text-[#5B6E87]">Dates are read only from the document. Nothing is estimated.</p>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <FileKey aria-hidden="true" className="h-4 w-4" />}
            Encrypt and add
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

function DocumentCard({ doc }: { doc: PersonalDocumentSummary }) {
  const unlocked = useVaultUnlocked();
  const [details, setDetails] = useState<PersonalDocumentDetails | null>(null);
  const [busy, setBusy] = useState<'reveal' | 'download' | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Decrypted details never outlive the unlocked state.
  useEffect(() => {
    if (!unlocked) setDetails(null);
  }, [unlocked]);

  async function post(path: string): Promise<Response | null> {
    const passphrase = vaultSession.getPassphrase();
    if (passphrase === null) return null;
    const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ passphrase }) });
    if (res.status === 401) vaultSession.lock();
    return res;
  }

  async function reveal(): Promise<void> {
    if (details !== null) return setDetails(null);
    setBusy('reveal');
    setError(null);
    try {
      const res = await post(`/api/documents/${doc.id}`);
      const body = (await res?.json().catch(() => null)) as { details?: PersonalDocumentDetails } | null;
      if (res?.ok && body?.details) setDetails(body.details);
      else if (res !== null && res.status !== 401) setError('The details could not be decrypted.');
    } catch {
      setError('Could not reach the vault.');
    } finally {
      setBusy(null);
    }
  }

  async function download(): Promise<void> {
    setBusy('download');
    setError(null);
    try {
      const res = await post(`/api/documents/${doc.id}/file`);
      if (res?.ok) {
        const url = URL.createObjectURL(await res.blob());
        const a = document.createElement('a');
        a.href = url;
        a.download = details?.filename ?? `${DOC_TYPE_LABELS[doc.doc_type]}-${doc.id}`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      } else if (res !== null && res.status !== 401) setError('The file could not be decrypted.');
    } catch {
      setError('Could not reach the vault.');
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
            <p className="truncate font-semibold text-[#0F1E33]">{doc.title}</p>
            <p className="truncate text-sm text-[#4E6784]">
              {DOC_TYPE_LABELS[doc.doc_type]}
              {doc.identifier_masked !== null && <span className="ml-2 tabular-nums">{doc.identifier_masked}</span>}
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
            Needs review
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
