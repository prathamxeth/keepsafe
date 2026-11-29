'use client';

import { useEffect, useRef, useState, type FormEvent, type ChangeEvent } from 'react';
import { Button, Glass, Input } from 'open-glass-ui';
import { motion, AnimatePresence } from 'motion/react';
import { Check, CircleX, CloudUpload, KeyRound, LoaderCircle, ShieldCheck, TriangleAlert, X } from 'lucide-react';
import { isAcceptablePassphrase } from '@/lib/security/vaultCrypto';
import { vaultSession } from '@/lib/security/vaultSession';
import { unlockSafe } from './vaultSafe';

const STORAGE_KEY = 'keepsafe_gemini_key';

interface OnboardingFlowProps {
  onComplete: () => void;
  onDismiss: () => void;
}

type Step = 'password' | 'upload' | 'gemini';

interface FileInfo {
  name: string;
  status: 'uploading' | 'success' | 'error';
  message?: string;
}

/** Guided 3-step onboarding for new users. */
export function OnboardingFlow({ onComplete, onDismiss }: OnboardingFlowProps) {
  const [step, setStep] = useState<Step>('password');
  const [passphrase, setPassphrase] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [files, setFiles] = useState<FileInfo[]>([]);
  const [geminiKey, setGeminiKey] = useState('');
  const [keyStatus, setKeyStatus] = useState<'idle' | 'verifying' | 'valid' | 'invalid'>('idle');

  const passInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    passInput.current?.focus();
  }, [step]);

  // Step 1: Create vault password
  async function handleCreatePassword(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy) return;
    setError(null);

    if (!isAcceptablePassphrase(passphrase)) {
      setError('Use at least 8 characters.');
      return;
    }
    if (passphrase !== confirm) {
      setError('The passwords do not match.');
      return;
    }

    setBusy(true);
    try {
      // A new safe stores its key record on this device before the password is accepted, so the next session can unwrap
      // it. A safe that already exists is opened with this password instead of being replaced.
      const created = await unlockSafe(passphrase);
      if (created.status === 'wrong') {
        setError("This device already has a safe, and that password doesn't open it.");
        return;
      }
      if (created.status === 'unrecoverable') {
        setError('This safe has documents whose key was never saved, so they cannot be opened.');
        return;
      }
      vaultSession.unlock(passphrase, { dek: created.dek });
      setPassphrase('');
      setConfirm('');
      setStep('upload');
    } catch {
      setError('Could not create your safe. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  // Step 2: Handle file upload
  async function handleFileUpload(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const fileList = event.currentTarget.files;
    if (!fileList || fileList.length === 0) return;

    const file = fileList[0];
    setFiles([{ name: file.name, status: 'uploading' }]);
    event.currentTarget.value = '';

    const formData = new FormData();
    formData.append('files', file, file.name);

    try {
      const res = await fetch('/api/ingest/upload', { method: 'POST', body: formData });
      const body = (await res.json()) as { results?: Array<{ status: string; receiptId?: number; reasons?: string[] }> };

      if (res.ok && body.results?.[0]) {
        const result = body.results[0];
        if (result.status === 'created' || result.status === 'needs_review') {
          setFiles([{ name: file.name, status: 'success' }]);
          setTimeout(() => {
            setStep('gemini');
          }, 800);
        } else if (result.status === 'duplicate') {
          setFiles([{ name: file.name, status: 'success', message: 'Already in your vault' }]);
          setTimeout(() => {
            setStep('gemini');
          }, 800);
        } else {
          setFiles([{ name: file.name, status: 'error', message: result.reasons?.[0] ?? 'Could not read file' }]);
        }
      } else {
        setFiles([{ name: file.name, status: 'error', message: 'Upload failed' }]);
      }
    } catch {
      setFiles([{ name: file.name, status: 'error', message: 'Could not reach the vault' }]);
    }
  }

  // Step 3: Save Gemini key (optional)
  async function handleSaveGeminiKey(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const trimmed = geminiKey.trim();

    if (trimmed === '') {
      // Skip - no key provided
      localStorage.removeItem(STORAGE_KEY);
      onComplete();
      return;
    }

    if (!trimmed.startsWith('AIza')) {
      setKeyStatus('invalid');
      return;
    }

    setKeyStatus('verifying');
    try {
      const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': trimmed },
        body: JSON.stringify({ contents: [{ parts: [{ text: 'Hi' }] }] }),
      });

      if (res.ok) {
        localStorage.setItem(STORAGE_KEY, trimmed);
        setKeyStatus('valid');
        setTimeout(onComplete, 500);
      } else if (res.status === 400 || res.status === 403) {
        setKeyStatus('invalid');
      } else if (res.status === 429) {
        // Rate limited but key is valid
        localStorage.setItem(STORAGE_KEY, trimmed);
        setKeyStatus('valid');
        setTimeout(onComplete, 500);
      } else {
        setKeyStatus('invalid');
      }
    } catch {
      // Network error - save key anyway, verify later
      localStorage.setItem(STORAGE_KEY, trimmed);
      onComplete();
    }
  }

  function handleSkipGemini(): void {
    localStorage.removeItem(STORAGE_KEY);
    onComplete();
  }

  const steps: Step[] = ['password', 'upload', 'gemini'];
  const currentIndex = steps.indexOf(step);

  return (
    <Glass as="section" aria-labelledby="onboarding-title" className="panel relative p-6">
      {/* Close button */}
      <Button
        type="button"
        variant="quiet"
        onClick={onDismiss}
        aria-label="Dismiss setup"
        className="!absolute !right-3 !top-3 !p-1.5"
      >
        <X aria-hidden="true" className="h-4 w-4" />
      </Button>

      {/* Step indicator */}
      <div className="mb-5 flex items-center justify-center gap-2">
        {steps.map((s, i) => (
          <div key={s} className="flex items-center gap-2">
            <span
              className={`grid h-7 w-7 place-items-center rounded-full text-xs font-semibold transition-colors ${
                i < currentIndex
                  ? 'bg-[#0E8A5B] text-white'
                  : i === currentIndex
                    ? 'bg-[#3B74B4] text-white'
                    : 'bg-[#9BA4B2]/25 text-[#5B6E87]'
              }`}
            >
              {i < currentIndex ? <Check aria-hidden="true" className="h-3.5 w-3.5" /> : i + 1}
            </span>
            {i < steps.length - 1 && (
              <div className={`h-0.5 w-6 rounded-full transition-colors ${i < currentIndex ? 'bg-[#0E8A5B]' : 'bg-[#9BA4B2]/25'}`} />
            )}
          </div>
        ))}
      </div>

      <h2 id="onboarding-title" className="text-center text-base font-semibold text-[#0F1E33]">
        {step === 'password' && 'Set Your Safe Password'}
        {step === 'upload' && 'Add Your First Document'}
        {step === 'gemini' && 'Connect Gemini AI (Optional)'}
      </h2>
      <p className="mt-1 text-center text-sm text-[#4E6784]">
        {step === 'password' && 'Your password protects your documents. KeepSafe never stores it.'}
        {step === 'upload' && 'Drop a receipt, bill, or ID to get started.'}
        {step === 'gemini' && 'Ask questions about your documents with AI.'}
      </p>

      <AnimatePresence>
        {step === 'password' && (
          <motion.form
            key="password"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.2 }}
            onSubmit={handleCreatePassword}
            className="mt-5 space-y-3"
          >
            <label className="block text-xs font-medium text-[#334A66]" htmlFor="onboard-password">
              Password
              <Input
                id="onboard-password"
                ref={passInput}
                type="password"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                autoComplete="new-password"
                maxLength={256}
                disabled={busy}
                className="!mt-1 !w-full !rounded-xl !py-2 !text-sm"
              />
            </label>
            <label className="block text-xs font-medium text-[#334A66]" htmlFor="onboard-confirm">
              Confirm password
              <Input
                id="onboard-confirm"
                type="password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                autoComplete="new-password"
                maxLength={256}
                disabled={busy}
                className="!mt-1 !w-full !rounded-xl !py-2 !text-sm"
              />
            </label>
            <div aria-live="polite" className="min-h-5">
              {error && (
                <p className="flex items-center gap-2 text-sm text-[#C42B45]">
                  <TriangleAlert aria-hidden="true" className="h-4 w-4 shrink-0" />
                  {error}
                </p>
              )}
            </div>
            <Button type="submit" variant="primary" disabled={busy || passphrase === '' || confirm === ''} className="!w-full">
              {busy ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <ShieldCheck aria-hidden="true" className="h-4 w-4" />}
              Create Password
            </Button>
          </motion.form>
        )}

        {step === 'upload' && (
          <motion.div
            key="upload"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.2 }}
            className="mt-5"
          >
            <button
              type="button"
              onClick={() => fileInput.current?.click()}
              className="flex w-full flex-col items-center gap-3 rounded-xl border-2 border-dashed border-[#9BA4B2]/70 bg-white/45 px-4 py-8 text-center transition-all hover:border-[#3B74B4] hover:bg-[#3B74B4]/5"
            >
              <CloudUpload aria-hidden="true" className="h-8 w-8 text-[#5B6E87]" />
              <p className="text-sm text-[#334A66]">
                Drop a PDF or photo, or{' '}
                <span className="font-medium text-[#2F639D] underline underline-offset-2">choose a file</span>
              </p>
            </button>
            <input
              ref={fileInput}
              type="file"
              accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
              hidden
              onChange={handleFileUpload}
            />

            <div aria-live="polite" className="mt-3 space-y-1.5">
              {files.map((f, i) => (
                <div key={`${f.name}-${i}`} className="flex items-center gap-2 rounded-lg border border-[#9BA4B2]/45 bg-white/60 px-3 py-2 text-xs">
                  {f.status === 'uploading' && <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin text-[#2F639D]" />}
                  {f.status === 'success' && <Check aria-hidden="true" className="h-4 w-4 text-[#0A6B47]" />}
                  {f.status === 'error' && <CircleX aria-hidden="true" className="h-4 w-4 text-[#C42B45]" />}
                  <span className="truncate text-[#172B46]">{f.name}</span>
                  {f.message && <span className="text-[#4E6784]">{f.message}</span>}
                </div>
              ))}
            </div>

            <Button type="button" variant="quiet" onClick={() => setStep('gemini')} className="!mt-4 !w-full">
              Skip for now
            </Button>
          </motion.div>
        )}

        {step === 'gemini' && (
          <motion.form
            key="gemini"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.2 }}
            onSubmit={handleSaveGeminiKey}
            className="mt-5 space-y-3"
          >
            <label className="block text-xs font-medium text-[#334A66]" htmlFor="gemini-key">
              Gemini API Key
              <Input
                id="gemini-key"
                ref={passInput}
                type="password"
                value={geminiKey}
                onChange={(e) => {
                  setGeminiKey(e.target.value);
                  setKeyStatus('idle');
                }}
                placeholder="AIza..."
                autoComplete="off"
                maxLength={100}
                disabled={keyStatus === 'verifying'}
                className="!mt-1 !w-full !rounded-xl !py-2 !text-sm"
              />
            </label>

            <div aria-live="polite" className="min-h-5">
              {keyStatus === 'invalid' && (
                <p className="flex items-center gap-2 text-sm text-[#C42B45]">
                  <TriangleAlert aria-hidden="true" className="h-4 w-4 shrink-0" />
                  That key doesn&apos;t look right. Check and try again.
                </p>
              )}
              {keyStatus === 'valid' && (
                <p className="flex items-center gap-2 text-sm text-[#0A6B47]">
                  <Check aria-hidden="true" className="h-4 w-4 shrink-0" />
                  Key saved! You can ask Gemini questions.
                </p>
              )}
            </div>

            <div className="flex gap-2">
              <Button type="button" variant="quiet" onClick={handleSkipGemini} disabled={keyStatus === 'verifying'} className="flex-1">
                Skip
              </Button>
              <Button type="submit" variant="primary" disabled={keyStatus === 'verifying'} className="flex-1">
                {keyStatus === 'verifying' ? (
                  <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" />
                ) : (
                  <KeyRound aria-hidden="true" className="h-4 w-4" />
                )}
                Save &amp; Verify
              </Button>
            </div>
          </motion.form>
        )}
      </AnimatePresence>
    </Glass>
  );
}
