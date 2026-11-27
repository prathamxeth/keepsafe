'use client';

import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { vaultSession, type VaultSession } from '@/lib/security/vaultSession';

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
  useEffect(() => {
    const clearOnPageExit = (): void => session.lock();
    window.addEventListener('pagehide', clearOnPageExit);
    window.addEventListener('beforeunload', clearOnPageExit);
    window.addEventListener('unload', clearOnPageExit);
    return () => {
      window.removeEventListener('pagehide', clearOnPageExit);
      window.removeEventListener('beforeunload', clearOnPageExit);
      window.removeEventListener('unload', clearOnPageExit);
      session.lock();
    };
  }, [session]);

  return <VaultSessionContext.Provider value={session}>{children}</VaultSessionContext.Provider>;
}

export function useVaultSessionInstance(): VaultSession {
  return useContext(VaultSessionContext);
}
