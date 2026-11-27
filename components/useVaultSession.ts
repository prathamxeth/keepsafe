'use client';

import { useSyncExternalStore } from 'react';
import { type VaultSessionSnapshot } from '@/lib/security/vaultSession';
import { useVaultSessionInstance } from './VaultSessionProvider';

const LOCKED_SNAPSHOT: VaultSessionSnapshot = { state: 'locked', isUnlocked: false };

/** The current browser-memory session state. Server rendering always sees a locked vault. */
export function useVaultSession(): VaultSessionSnapshot {
  const session = useVaultSessionInstance();
  return useSyncExternalStore(
    (listener) => session.subscribe(listener),
    () => session.getSnapshot(),
    () => LOCKED_SNAPSHOT,
  );
}

/** True while the Personal Vault is unlocked. Re-renders when it locks, including auto-lock. */
export function useVaultUnlocked(): boolean {
  return useVaultSession().isUnlocked;
}
