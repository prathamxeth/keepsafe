'use client';

import { apiFetch } from '@/lib/client/apiFetch';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Badge } from 'open-glass-ui';

export const POLL_INTERVAL_MS = 3000;

/**
 * Polls /api/vault/version every 3 s and calls router.refresh() when it changes, so files the
 * watcher ingests appear without a reload. Polling pauses while the tab is hidden and runs at once
 * when it is shown again. The server passes the version it rendered with.
 */
export function LiveRefresh({ initialVersion }: { initialVersion: string }) {
  const router = useRouter();
  const known = useRef(initialVersion);
  const [online, setOnline] = useState(true);

  // A refresh re-renders the page with the new version; adopt it so it is not refreshed twice.
  useEffect(() => {
    known.current = initialVersion;
  }, [initialVersion]);

  useEffect(() => {
    const controller = new AbortController();
    let inFlight = false;

    async function poll(): Promise<void> {
      if (inFlight || document.hidden) return;
      inFlight = true;
      try {
        const res = await apiFetch('/api/vault/version', { cache: 'no-store', signal: controller.signal });
        if (!res.ok) throw new Error(`status ${res.status}`);
        const body = (await res.json()) as { version?: unknown };
        setOnline(true);
        if (typeof body.version === 'string' && body.version !== known.current) {
          known.current = body.version;
          router.refresh();
        }
      } catch {
        if (!controller.signal.aborted) setOnline(false);
      } finally {
        inFlight = false;
      }
    }

    const timer = window.setInterval(() => void poll(), POLL_INTERVAL_MS);
    const onVisibility = (): void => {
      if (!document.hidden) void poll();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [router]);

  return (
    <Badge
      role="status"
      tone={online ? 'positive' : 'warning'}
      title={online ? 'New receipts appear automatically' : 'The vault is not responding'}
      className={`chip ${online ? '!border-[#0E8A5B]/35 !bg-[#0E8A5B]/10 !text-[#0A6B47]' : '!border-[#B86B00]/35 !bg-[#B86B00]/10 !text-[#8F5400]'}`}
    >
      <span aria-hidden="true" className={`h-2 w-2 rounded-full ${online ? 'animate-pulse bg-[#0E8A5B]' : 'bg-[#B86B00]'}`} />
      {online ? 'Live' : 'Offline'}
    </Badge>
  );
}
