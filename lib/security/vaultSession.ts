// Portable, browser-memory-only vault session state. This module deliberately has no browser
// globals or React imports; lifecycle listeners live in VaultSessionProvider.tsx.
import { AUTO_LOCK_MS } from '@/lib/documents/types';

export type VaultSessionState = 'locked' | 'unlocking' | 'unlocked' | 'rewrapping';

export interface VaultSessionKeyMaterial {
  kek: CryptoKey | null;
  dek: CryptoKey | null;
}

export interface VaultSessionOptions {
  autoLockMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  now?: () => number;
}

export interface VaultSessionSnapshot {
  state: VaultSessionState;
  isUnlocked: boolean;
}

export interface VaultSession {
  getState(): VaultSessionState;
  getSnapshot(): VaultSessionSnapshot;
  isUnlocked(): boolean;
  /** The passphrase while the session is active, otherwise null. */
  getPassphrase(): string | null;
  /** The passphrase-derived key-encryption key while the session is active, otherwise null. */
  getKek(): CryptoKey | null;
  /** The plaintext document-encryption key while the session is active, otherwise null. */
  getDek(): CryptoKey | null;
  getKeyMaterial(): VaultSessionKeyMaterial;
  /** The decrypted payload bytes held by the browser, otherwise null. */
  getDecryptedPayload(): Uint8Array | null;
  /** Decrypted structured fields held by the browser, otherwise null. */
  getDecryptedFields(): unknown | null;
  unlock(passphrase: string, keyMaterial?: Partial<VaultSessionKeyMaterial>): void;
  beginUnlock(): void;
  failUnlock(): void;
  beginRewrap(): void;
  completeRewrap(passphrase?: string, keyMaterial?: Partial<VaultSessionKeyMaterial>): void;
  failRewrap(): void;
  setKeyMaterial(kek: CryptoKey | null, dek: CryptoKey | null): void;
  setDecryptedPayload(payload: Uint8Array | null): void;
  setDecryptedFields(fields: unknown | null): void;
  lock(): void;
  /** Counts as activity: restarts the auto-lock timer. Does nothing while locked. */
  touch(): void;
  /** Milliseconds until the vault locks itself, or 0 when it is locked. */
  remainingMs(): number;
  /** Calls `listener` whenever the session state changes. Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
}

export function createVaultSession(options: VaultSessionOptions = {}): VaultSession {
  const autoLockMs = options.autoLockMs ?? AUTO_LOCK_MS;
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const now = options.now ?? Date.now;

  let state: VaultSessionState = 'locked';
  let passphrase: string | null = null;
  let kek: CryptoKey | null = null;
  let dek: CryptoKey | null = null;
  let decryptedPayload: Uint8Array | null = null;
  let decryptedFields: unknown | null = null;
  let deadline = 0;
  let handle: unknown = null;
  let timerGeneration = 0;
  let snapshot: VaultSessionSnapshot = { state: 'locked', isUnlocked: false };
  const listeners = new Set<() => void>();

  const notify = (): void => {
    snapshot = { state, isUnlocked: state === 'unlocked' };
    listeners.forEach((listener) => listener());
  };

  const clearDecryptedPayload = (): void => {
    if (decryptedPayload !== null) decryptedPayload.fill(0);
    decryptedPayload = null;
  };

  const clearSecretState = (): void => {
    clearDecryptedPayload();
    decryptedFields = null;
    passphrase = null;
    kek = null;
    dek = null;
  };

  const cancelTimer = (): void => {
    timerGeneration += 1;
    if (handle !== null) clearTimer(handle);
    handle = null;
    deadline = 0;
  };

  const arm = (): void => {
    cancelTimer();
    deadline = now() + autoLockMs;
    const generation = timerGeneration;
    handle = setTimer(() => {
      if (generation === timerGeneration) lock();
    }, autoLockMs);
  };

  function lock(): void {
    const wasActive = state !== 'locked' || passphrase !== null || kek !== null || dek !== null || decryptedPayload !== null || decryptedFields !== null;
    cancelTimer();
    clearSecretState();
    state = 'locked';
    if (wasActive) notify();
  }

  const applyKeyMaterial = (keyMaterial: Partial<VaultSessionKeyMaterial> | undefined): void => {
    if (keyMaterial === undefined) return;
    if ('kek' in keyMaterial) kek = keyMaterial.kek ?? null;
    if ('dek' in keyMaterial) dek = keyMaterial.dek ?? null;
  };

  return {
    getState: () => state,
    getSnapshot: () => snapshot,
    isUnlocked: () => state === 'unlocked',
    getPassphrase: () => passphrase,
    getKek: () => kek,
    getDek: () => dek,
    getKeyMaterial: () => ({ kek, dek }),
    getDecryptedPayload: () => decryptedPayload,
    getDecryptedFields: () => decryptedFields,
    unlock(value: string, keyMaterial?: Partial<VaultSessionKeyMaterial>): void {
      if (typeof value !== 'string' || value === '') throw new RangeError('passphrase must be a non-empty string');
      const changed = state !== 'unlocked';
      passphrase = value;
      applyKeyMaterial(keyMaterial);
      state = 'unlocked';
      arm();
      if (changed) notify();
    },
    beginUnlock(): void {
      if (state === 'locked') {
        state = 'unlocking';
        notify();
      }
    },
    failUnlock(): void {
      lock();
    },
    beginRewrap(): void {
      if (state !== 'unlocked') return;
      state = 'rewrapping';
      notify();
    },
    completeRewrap(value?: string, keyMaterial?: Partial<VaultSessionKeyMaterial>): void {
      if (state !== 'rewrapping' && state !== 'unlocked') return;
      if (value !== undefined && (typeof value !== 'string' || value === '')) throw new RangeError('passphrase must be a non-empty string');
      if (value !== undefined) passphrase = value;
      applyKeyMaterial(keyMaterial);
      state = 'unlocked';
      arm();
      notify();
    },
    failRewrap(): void {
      lock();
    },
    setKeyMaterial(newKek: CryptoKey | null, newDek: CryptoKey | null): void {
      kek = newKek;
      dek = newDek;
    },
    setDecryptedPayload(payload: Uint8Array | null): void {
      clearDecryptedPayload();
      decryptedPayload = payload;
    },
    setDecryptedFields(fields: unknown | null): void {
      decryptedFields = fields;
    },
    lock,
    touch(): void {
      if (state === 'unlocked' || state === 'rewrapping') arm();
    },
    remainingMs: () => (state === 'locked' ? 0 : Math.max(0, deadline - now())),
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** The one session the page shares between the Personal Vault tab and Ask My Drawer. */
export const vaultSession: VaultSession = createVaultSession();
