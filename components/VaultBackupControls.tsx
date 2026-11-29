'use client';

import { useRef, useState, useSyncExternalStore, type ChangeEvent } from 'react';
import { ArchiveRestore, Download, LoaderCircle, ShieldCheck, TriangleAlert } from 'lucide-react';
import { Button } from 'open-glass-ui';
import type { VaultSession } from '@/lib/security/vaultSession';
import { useVaultSessionInstance } from './VaultSessionProvider';
import { downloadSafeBackup, restoreFromBackup } from './vaultBackupFlow';

interface VaultBackupControlsProps {
  /** Injectable for tests. The app uses the shared page session. */
  session?: VaultSession;
}

interface Notice {
  tone: 'ok' | 'error';
  text: string;
}

export const LOCKED_BACKUP_HINT = 'Unlock your Personal Vault to make or restore a backup.';

/** Saves text as a file through the browser's normal download. */
function saveTextFile(fileName: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Safe backup controls for the Devices panel: download the safe, or restore a backup file into it. */
export function VaultBackupControls({ session: injected }: VaultBackupControlsProps) {
  const contextSession = useVaultSessionInstance();
  const session = injected ?? contextSession;
  const unlocked = useSyncExternalStore(session.subscribe, session.isUnlocked, session.isUnlocked);
  const [busy, setBusy] = useState<'download' | 'restore' | null>(null);
  const [stage, setStage] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  async function onDownload(): Promise<void> {
    const passphrase = session.getPassphrase();
    if (passphrase === null) {
      setNotice({ tone: 'error', text: LOCKED_BACKUP_HINT });
      return;
    }
    setBusy('download');
    setNotice(null);
    setStage('Preparing your backup…');
    const outcome = await downloadSafeBackup(passphrase);
    session.touch();
    setBusy(null);
    setStage('');
    if (!outcome.ok) {
      setNotice({ tone: 'error', text: outcome.message });
      return;
    }
    saveTextFile(outcome.fileName, outcome.text);
    setNotice({ tone: 'ok', text: outcome.message });
  }

  async function onFileChosen(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file === undefined) return;
    const passphrase = session.getPassphrase();
    if (passphrase === null) {
      setNotice({ tone: 'error', text: LOCKED_BACKUP_HINT });
      return;
    }
    setBusy('restore');
    setNotice(null);
    setStage('Reading the file…');
    let text: string;
    try {
      text = await file.text();
    } catch {
      setBusy(null);
      setStage('');
      setNotice({ tone: 'error', text: 'That file could not be read. Choose the backup file again.' });
      return;
    }
    const outcome = await restoreFromBackup(text, passphrase, { onStage: setStage });
    session.touch();
    setBusy(null);
    setStage('');
    setNotice(outcome.ok ? { tone: 'ok', text: outcome.message } : { tone: 'error', text: outcome.message });
  }

  const actionsDisabled = !unlocked || busy !== null;

  return (
    <section aria-labelledby="safe-backup-title" className="space-y-3 rounded-xl border border-[#9BA4B2]/45 bg-white/70 p-3">
      <div className="flex items-start gap-2">
        <ShieldCheck aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[#2F639D]" />
        <div className="min-w-0">
          <h2 id="safe-backup-title" className="text-sm font-semibold text-[#172B46]">
            Safe backup
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-[#4E6784]">
            Copy your documents and receipts into one file. Your documents stay encrypted inside it, and the file never contains your Vault Password.
          </p>
        </div>
      </div>
      {!unlocked && <p className="text-xs font-medium text-[#8A5A00]">{LOCKED_BACKUP_HINT}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="quiet" disabled={actionsDisabled} onClick={() => void onDownload()} className="!text-xs">
          <Download aria-hidden="true" className="h-3.5 w-3.5" />
          Download Safe Backup
        </Button>
        <Button type="button" variant="quiet" disabled={actionsDisabled} onClick={() => fileInput.current?.click()} className="!text-xs">
          <ArchiveRestore aria-hidden="true" className="h-3.5 w-3.5" />
          Restore from Backup
        </Button>
        <input
          ref={fileInput}
          type="file"
          accept=".keepsafe.json,.json,application/json"
          className="sr-only"
          tabIndex={-1}
          aria-label="Backup file to restore"
          onChange={(event) => void onFileChosen(event)}
        />
      </div>
      <p className="text-[11px] leading-relaxed text-[#5B6E87]">
        Restoring only adds what is missing. Anything already in your safe is skipped, so running it again is safe.
      </p>
      <div role="status" aria-live="polite" className="min-h-5 text-xs">
        {busy !== null && (
          <span className="inline-flex items-center gap-2 text-[#334A66]">
            <LoaderCircle aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
            {stage}
          </span>
        )}
        {busy === null && notice !== null && (
          <span className={`inline-flex items-start gap-2 ${notice.tone === 'ok' ? 'text-[#0A6B47]' : 'text-[#C42B45]'}`}>
            {notice.tone === 'error' && <TriangleAlert aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
            {notice.text}
          </span>
        )}
      </div>
    </section>
  );
}
