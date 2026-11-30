'use client';

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Button, Glass, Input } from 'open-glass-ui';
import { KeyRound, LoaderCircle, ShieldCheck, TriangleAlert, X } from 'lucide-react';
import { AUTO_LOCK_MS } from '@/lib/documents/types';
import { apiFetch } from '@/lib/client/apiFetch';
import { isAcceptablePassphrase } from '@/lib/security/vaultCrypto';
import { vaultSession } from '@/lib/security/vaultSession';
import { unlockSafe } from './vaultSafe';

type Setup = 'checking' | 'create' | 'unlock';

/**
 * Passphrase prompt for the Personal Vault. On a vault with no documents it asks the person to
 * choose a passphrase and type it twice, because a mistyped first passphrase cannot be recovered.
 * The password never leaves the browser. It unwraps the stored key record here, and is kept in memory only if it opens
 * the safe. The first setup stores that key record, so every later unlock reuses the same key.
 */
export function VaultUnlockModal({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLInputElement>(null);
  const [setup, setSetup] = useState<Setup>('checking');
  const [passphrase, setPassphrase] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch('/api/documents/unlock')
      .then((r) => r.json() as Promise<{ initialized?: boolean }>)
      .then((b) => !cancelled && setSetup(b.initialized === false ? 'create' : 'unlock'))
      .catch(() => !cancelled && setSetup('unlock'));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    first.current?.focus();
  }, [setup]);

  // Keep Tab inside the dialog and let Escape close it. The dialog is modal, so focus returns to the
  // button that opened it through the browser's own restoration when it unmounts.
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape') {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== 'Tab' || dialog.current === null) return;
    const items = [...dialog.current.querySelectorAll<HTMLElement>('input, button:not([disabled])')];
    if (items.length === 0) return;
    const firstItem = items[0];
    const lastItem = items[items.length - 1];
    if (event.shiftKey && document.activeElement === firstItem) {
      event.preventDefault();
      lastItem.focus();
    } else if (!event.shiftKey && document.activeElement === lastItem) {
      event.preventDefault();
      firstItem.focus();
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy) return;
    setError(null);
    if (!isAcceptablePassphrase(passphrase)) {
      setError('Use at least 8 characters.');
      return;
    }
    if (setup === 'create' && passphrase !== confirm) {
      setError('The two passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      const result = await unlockSafe(passphrase);
      if (result.status === 'wrong') {
        setError("That Vault Password doesn't open this safe.");
        return;
      }
      if (result.status === 'unrecoverable') {
        setError('This safe has documents whose key was never saved, so they cannot be opened.');
        return;
      }
      vaultSession.unlock(passphrase, { dek: result.dek });
      setPassphrase('');
      setConfirm('');
      onClose();
      return;
    } catch {
      setError('Could not reach the vault. Is KeepSafe still running?');
    } finally {
      setBusy(false);
    }
  }

  const creating = setup === 'create';
  const minutes = AUTO_LOCK_MS / 60_000;

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-[#0F1E33]/45 p-4 backdrop-blur-sm" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="unlock-title" aria-describedby="unlock-help" onKeyDown={onKeyDown} className="w-full max-w-md">
        <Glass className="panel space-y-4 p-6">
          <div className="flex items-start justify-between gap-3">
            <h2 id="unlock-title" className="panel-title !text-base">
              <KeyRound aria-hidden="true" className="h-5 w-5 text-[#2F639D]" />
              {creating ? 'Create your Vault Password' : 'Unlock Safe'}
            </h2>
            <Button type="button" variant="quiet" onClick={onClose} aria-label="Close" className="!p-1.5">
              <X aria-hidden="true" className="h-4 w-4" />
            </Button>
          </div>
          <p id="unlock-help" className="text-sm text-[#334A66]">
            {creating
              ? 'Your Vault Password protects your IDs and policies. KeepSafe never stores it, so if you forget it, your documents cannot be recovered.'
              : `Enter your Vault Password to open your documents. Your safe locks again after ${minutes} minutes without use.`}
          </p>
          <form onSubmit={submit} className="space-y-3">
            <label className="block text-xs font-medium text-[#334A66]" htmlFor="vault-passphrase">
              Vault Password
              <Input
                id="vault-passphrase"
                ref={first}
                type="password"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                autoComplete={creating ? 'new-password' : 'current-password'}
                maxLength={256}
                disabled={setup === 'checking'}
                className="!mt-1 !w-full !rounded-xl !py-2 !text-sm"
              />
            </label>
            {creating && (
              <label className="block text-xs font-medium text-[#334A66]" htmlFor="vault-passphrase-confirm">
                Type it again
                <Input
                  id="vault-passphrase-confirm"
                  type="password"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  autoComplete="new-password"
                  maxLength={256}
                  className="!mt-1 !w-full !rounded-xl !py-2 !text-sm"
                />
              </label>
            )}
            <div aria-live="polite" className="min-h-5">
              {error !== null && (
                <p className="flex items-center gap-2 text-sm text-[#C42B45]">
                  <TriangleAlert aria-hidden="true" className="h-4 w-4 shrink-0" />
                  {error}
                </p>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="quiet" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={busy || setup === 'checking' || passphrase === ''}>
                {busy ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <ShieldCheck aria-hidden="true" className="h-4 w-4" />}
                {creating ? 'Create Password' : 'Unlock Safe'}
              </Button>
            </div>
          </form>
        </Glass>
      </div>
    </div>
  );
}
