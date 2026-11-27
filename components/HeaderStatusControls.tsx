'use client';

import { useEffect, useState } from 'react';
import { Button, Glass } from 'open-glass-ui';
import { MonitorSmartphone, X } from 'lucide-react';
import { ConnectDevicesPanel } from './DrawerPanel';
import { LiveRefresh } from './LiveRefresh';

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

/**
 * The compact header controls. The device setup opens as a modal inside the dashboard pane, so
 * receipt cards and other dashboard panels can never overlap its pairing instructions.
 */
export function HeaderStatusControls({ initialVersion, shareTokenStatus }: HeaderStatusControlsProps) {
  const [devicesOpen, setDevicesOpen] = useState(false);
  const panelId = 'devices-panel';

  useEffect(() => {
    if (!devicesOpen) return;
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setDevicesOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [devicesOpen]);

  return (
    <div className="flex items-center gap-2">
      <LiveRefresh initialVersion={initialVersion} />
      <Button
        type="button"
        variant="quiet"
        aria-expanded={devicesOpen}
        aria-controls={panelId}
        onClick={() => setDevicesOpen(true)}
        className="!gap-1.5 !rounded-full !px-2.5 !py-1.5 !text-xs"
      >
        <MonitorSmartphone aria-hidden="true" className="h-3.5 w-3.5" />
        Devices
      </Button>
      {devicesOpen && (
        <div className="fixed inset-0 z-50 flex items-start justify-center p-3 sm:p-6">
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
            aria-label="Device pairing and share-token status"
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
            <ConnectDevicesPanel />
          </Glass>
        </div>
      )}
    </div>
  );
}
