'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, Glass } from 'open-glass-ui';
import { LockKeyhole, Settings, X } from 'lucide-react';
import { apiFetch } from '@/lib/client/apiFetch';
import { vaultSession } from '@/lib/security/vaultSession';
import { useVaultUnlocked } from './useVaultSession';
import { ConnectDevicesPanel } from './DrawerPanel';
import { VaultBackupControls } from './VaultBackupControls';
import { LiveRefresh } from './LiveRefresh';
import { QuickFetchTrigger } from './QuickFetchTrigger';

export type ShareTokenStatus = 'enabled' | 'disabled' | 'invalid';

interface HeaderStatusControlsProps {
  initialVersion: string;
  /** Only the configuration state, never the token itself. */
  shareTokenStatus: ShareTokenStatus;
}

const tokenStatusText: Readonly<Record<ShareTokenStatus, string>> = {
  enabled: 'Share-token protection is enabled for this vault.',
  disabled: 'Share-token protection is not configured for this vault.',
  invalid: 'Share-token protection is configured incorrectly. Requests are refused until it is fixed.',
};

function LockVaultButton() {
  const unlocked = useVaultUnlocked();
  const [busy, setBusy] = useState(false);

  async function lockVault(): Promise<void> {
    if (busy) return;
    setBusy(true);
    // Clear browser-held key material before making the network request. The vault is safe even
    // if the logout endpoint is unavailable or the access cookie has already expired.
    vaultSession.lock();
    try {
      const response = await apiFetch('/api/auth/logout', { method: 'POST' });
      if (response.ok || response.status === 401) window.location.assign('/?locked=1');
    } catch {
      // The in-memory vault is already locked. The next request will ask for access again.
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button
      type="button"
      variant="quiet"
      onClick={() => void lockVault()}
      disabled={busy}
      aria-label="Lock Vault"
      title={unlocked ? 'Lock Vault and sign out' : 'Vault is locked'}
      className="!text-xs"
    >
      <LockKeyhole aria-hidden="true" className="h-4 w-4" />
      {busy ? 'Locking…' : 'Lock Vault'}
    </Button>
  );
}

/**
 * The compact header controls. Device setup renders through a document-body portal so the dialog
 * escapes the header's glass backdrop filter and can never be covered or clipped by dashboard cards.
 */
export function HeaderStatusControls({ initialVersion, shareTokenStatus }: HeaderStatusControlsProps) {
  const [devicesOpen, setDevicesOpen] = useState(false);
  const [portalRoot, setPortalRoot] = useState<HTMLElement | null>(null);
  const panelId = 'devices-panel';

  useEffect(() => {
    setPortalRoot(document.body);
  }, []);

  useEffect(() => {
    if (!devicesOpen) return;
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setDevicesOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [devicesOpen]);

  const devicesModal =
    devicesOpen && portalRoot !== null
      ? createPortal(
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <button
              type="button"
              aria-label="Close devices overlay"
              onClick={() => setDevicesOpen(false)}
              className="absolute inset-0 cursor-default bg-[#0F1E33]/45 backdrop-blur-sm"
            />
            <Glass
              id={panelId}
              as="section"
              role="dialog"
              aria-modal="true"
              aria-label="Devices & sync"
              className="relative z-10 max-h-full w-full max-w-2xl overflow-y-auto !bg-white/95 p-4 !shadow-[0_18px_55px_rgba(8,26,54,0.35)] backdrop-blur-md sm:p-5"
            >
              <div className="mb-3 flex items-start justify-between gap-3 border-b border-[#9BA4B2]/45 pb-3">
                <p className={`text-xs font-medium ${shareTokenStatus === 'enabled' ? 'text-[#0A6B47]' : shareTokenStatus === 'invalid' ? 'text-[#C42B45]' : 'text-[#5B6E87]'}`}>
                  {tokenStatusText[shareTokenStatus]}
                </p>
                <Button
                  type="button"
                  variant="ghost"
                  aria-label="Close devices"
                  autoFocus
                  onClick={() => setDevicesOpen(false)}
                  className="!h-7 !w-7 !shrink-0 !p-0"
                >
                  <X aria-hidden="true" className="h-4 w-4" />
                </Button>
              </div>
              <VaultBackupControls />
              <div aria-hidden="true" className="my-4 h-px bg-[#9BA4B2]/45" />
              <ConnectDevicesPanel />
            </Glass>
          </div>,
          portalRoot,
        )
      : null;

  return (
    <>
      <div className="flex items-center gap-2">
        <QuickFetchTrigger />
        <LockVaultButton />
        <LiveRefresh initialVersion={initialVersion} />
        <Button
          type="button"
          variant="quiet"
          aria-label="Devices & sync"
          title="Devices & sync"
          aria-expanded={devicesOpen}
          aria-controls={panelId}
          onClick={() => setDevicesOpen(true)}
          className="!h-8 !w-8 !rounded-full !p-0"
        >
          <Settings aria-hidden="true" className="h-4 w-4" />
        </Button>
      </div>
      {devicesModal}
    </>
  );
}
