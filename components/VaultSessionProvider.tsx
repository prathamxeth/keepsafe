'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { ShieldAlert, X } from 'lucide-react';
import { vaultSession, type VaultSession } from '@/lib/security/vaultSession';
import { SESSION_EXPIRED_EVENT } from '@/lib/client/apiFetch';
import { Button } from 'open-glass-ui';

const VaultSessionContext = createContext<VaultSession>(vaultSession);

interface VaultSessionProviderProps {
  children: ReactNode;
  /** Injectable for client tests; production uses the shared page session. */
  session?: VaultSession;
}

/**
 * Installs browser lifecycle cleanup around the portable in-memory session. No key material is
 * placed in React context or props; consumers read it from the session only while unlocked.
 */
export function VaultSessionProvider({ children, session = vaultSession }: VaultSessionProviderProps) {
  const [sessionExpired, setSessionExpired] = useState(false);

  useEffect(() => {
    const clearOnPageExit = (): void => session.lock();
    window.addEventListener('pagehide', clearOnPageExit);
    window.addEventListener('beforeunload', clearOnPageExit);

    const onSessionExpired = (): void => {
      session.lock();
      setSessionExpired(true);
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, onSessionExpired);

    return () => {
      window.removeEventListener('pagehide', clearOnPageExit);
      window.removeEventListener('beforeunload', clearOnPageExit);
      window.removeEventListener(SESSION_EXPIRED_EVENT, onSessionExpired);
      session.lock();
    };
  }, [session]);

  return (
    <VaultSessionContext.Provider value={session}>
      {children}
      {sessionExpired && (
        <div className="fixed inset-x-0 bottom-4 z-[100] mx-auto flex max-w-xl items-center gap-3 rounded-xl border border-[#B86B00]/35 bg-[#FFF8E8]/95 px-4 py-3 text-sm text-[#6F4300] shadow-card backdrop-blur-md" role="alert">
          <ShieldAlert aria-hidden="true" className="h-5 w-5 shrink-0 text-[#B86B00]" />
          <p className="min-w-0 flex-1">Your access session expired. Sign in again to continue. Your chat draft is still here.</p>
          <Button type="button" variant="quiet" onClick={() => window.location.assign('/?reauth=1')} className="shrink-0 !text-xs">
            Sign in again
          </Button>
          <button type="button" aria-label="Dismiss session expiry notice" onClick={() => setSessionExpired(false)} className="rounded p-1 hover:bg-[#B86B00]/10">
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>
      )}
    </VaultSessionContext.Provider>
  );
}

export function useVaultSessionInstance(): VaultSession {
  return useContext(VaultSessionContext);
}
