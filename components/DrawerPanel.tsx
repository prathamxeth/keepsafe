'use client';

import { useState, type ReactNode } from 'react';
import { Button, Glass } from 'open-glass-ui';
import { motion } from 'motion/react';
import { SimulateEmailButton } from './SimulateEmailButton';

const MotionColumn = motion.div as unknown as React.ComponentType<Record<string, unknown>>;

/**
 * The spring that slides the receipt sheet in. Only the animation is a client component: the
 * receipt markup inside stays server-rendered, so no receipt data crosses as JSON.
 * `prefers-reduced-motion` is handled globally in globals.css.
 */
export function DrawerPanel({ children }: { children: ReactNode }) {
  return (
    <MotionColumn
      className="flex h-full flex-col"
      initial={{ x: 28, opacity: 0 }}
      animate={{ x: 0, opacity: 1 }}
      transition={{ type: 'spring', stiffness: 320, damping: 32 }}
    >
      {children}
    </MotionColumn>
  );
}

export interface DeviceGuide {
  id: 'ios' | 'android' | 'macos' | 'linux' | 'windows';
  title: string;
  detail: string;
  /** What the Copy button puts on the clipboard. */
  command: string;
}

/**
 * Setup steps for each platform. Static text only: nothing here talks to the server, so the panel
 * is safe to render anywhere. `<computer>` stands for this machine's name or LAN address.
 */
export const DEVICE_GUIDES: readonly DeviceGuide[] = [
  {
    id: 'ios',
    title: 'iPhone, iPad & Mac: Apple Shortcut',
    detail:
      'Safari has no web share target, so use a Shortcut: Receive files and text from the Share Sheet, then Get Contents of URL with POST and a Form body (files, text, response = json). This command sends the same request.',
    command:
      'curl -F "files=@receipt.pdf" -F response=json -H "X-PaperTrail-Token: $PAPERTRAIL_SHARE_TOKEN" http://<computer>.local:3000/api/ingest/share-target',
  },
  {
    id: 'android',
    title: 'Android: installed app share target',
    detail:
      'Chrome installs apps only from a secure origin. Serve KeepSafe over HTTPS with a certificate the phone trusts, or for a home network enable this flag for http://<computer>:3000. With PAPERTRAIL_SHARE_TOKEN set, first open /?token=<URL-encoded-token> in Chrome to set the app cookie and clear the address, then install and share.',
    command: 'chrome://flags/#unsafely-treat-insecure-origin-as-secure',
  },
  {
    id: 'macos',
    title: 'macOS: Finder Quick Action',
    detail:
      'Links Desktop/PaperTrail Inbox to inbox-drop, keeps the server running as a LaunchAgent, and adds Send to PaperTrail to the Finder right-click menu.',
    command: 'npm run build && sh scripts/desktop/install-macos.sh',
  },
  {
    id: 'linux',
    title: 'Linux: Open With (GNOME, KDE)',
    detail: 'Keeps the server running as a systemd user service and adds KeepSafe Vault to Open With for PDF, PNG and JPEG files.',
    command: 'npm run build && sh scripts/desktop/install-linux.sh',
  },
  {
    id: 'windows',
    title: 'Windows: Send To',
    detail: 'Adds a KeepSafe Vault shortcut to Send To. Right-click receipts, then Send to > KeepSafe Vault while KeepSafe is running.',
    command: 'powershell -ExecutionPolicy Bypass -File scripts\\desktop\\install-windows.ps1',
  },
];

type CopyState = { id: string; ok: boolean } | null;

/** Copies text, falling back to execCommand where the async Clipboard API is unavailable (plain-HTTP LAN pages). */
async function copyText(value: string): Promise<boolean> {
  if (window.isSecureContext && navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      // Permission denied: try the fallback below.
    }
  }
  const area = document.createElement('textarea');
  area.value = value;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    area.remove();
  }
}

/** Devices and operating systems setup, opened from the compact Devices control in the dashboard header. */
export function ConnectDevicesPanel() {
  const [copied, setCopied] = useState<CopyState>(null);

  async function copy(id: string, value: string): Promise<void> {
    const ok = await copyText(value);
    setCopied({ id, ok });
    window.setTimeout(() => setCopied((current) => (current?.id === id ? null : current)), 2000);
  }

  return (
    <div className="space-y-3">
      <div>
        <h2 className="text-base font-semibold text-[#0F1E33]">Connect devices &amp; OS</h2>
        <p className="mt-1 text-xs leading-relaxed text-[#4E6784]">
          Everything stays on your network: phones and other computers post to this KeepSafe server directly.
        </p>
      </div>
      <div className="rounded-xl border border-[#9BA4B2]/45 bg-white/40 p-3">
        <h3 className="text-sm font-semibold text-[#172B46]">Test receipt ingestion</h3>
        <p className="mt-1 text-xs leading-relaxed text-[#4E6784]">
          Simulate an incoming receipt email to see a new card and its countdown badges appear, before connecting a real device.
        </p>
        <div className="mt-2">
          <SimulateEmailButton />
        </div>
      </div>
      <ul className="grid gap-2">
        {DEVICE_GUIDES.map((guide) => {
          const state = copied?.id === guide.id ? copied : null;
          return (
            <li key={guide.id}>
              <Glass className="!rounded-xl p-3 !shadow-none">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold text-[#172B46]">{guide.title}</h3>
                    <p className="mt-1 text-xs leading-relaxed text-[#4E6784]">{guide.detail}</p>
                  </div>
                  <Button
                    type="button"
                    variant="quiet"
                    aria-label={`Copy the ${guide.title} command`}
                    className="shrink-0 !px-2 !py-1 !text-xs"
                    onClick={() => void copy(guide.id, guide.command)}
                  >
                    {state === null ? 'Copy' : state.ok ? 'Copied' : 'Select text'}
                  </Button>
                </div>
                <code className="mt-2 block select-all overflow-x-auto whitespace-pre rounded-lg bg-[#0F1E33]/[.06] p-2 font-mono text-[10px] leading-relaxed text-[#334A66]">
                  {guide.command}
                </code>
              </Glass>
            </li>
          );
        })}
      </ul>
      <p aria-live="polite" className="sr-only">
        {copied === null ? '' : copied.ok ? 'Command copied.' : 'Copy failed. Select the command text instead.'}
      </p>
      <p className="text-[11px] leading-relaxed text-[#5B6E87]">
        Optional vault token: start KeepSafe with PAPERTRAIL_SHARE_TOKEN (16+ characters) to protect the dashboard and every API.
        Shortcuts and curl send it as X-PaperTrail-Token. An Android browser share target cannot send that header, so first open
        /?token=&lt;URL-encoded-token&gt; in the same browser or installed app. It sets an HttpOnly, SameSite=Lax cookie and redirects
        to the clean address before sharing.
      </p>
    </div>
  );
}
