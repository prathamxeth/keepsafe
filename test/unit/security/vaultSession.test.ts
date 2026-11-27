import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTO_LOCK_MS } from '@/lib/documents/types';
import { createVaultSession, vaultSession } from '@/lib/security/vaultSession';
import { encodePassphraseHeader, readPassphraseHeader, PASSPHRASE_HEADER } from '@/lib/documents/passphraseHeader';

describe('vault session', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('is locked until a passphrase is given, and holds it only while unlocked', () => {
    const s = createVaultSession();
    expect(s.isUnlocked()).toBe(false);
    expect(s.getPassphrase()).toBeNull();
    s.unlock('correct horse battery');
    expect(s.isUnlocked()).toBe(true);
    expect(s.getPassphrase()).toBe('correct horse battery');
    s.lock();
    expect(s.isUnlocked()).toBe(false);
    expect(s.getPassphrase()).toBeNull();
  });

  it('auto-locks after exactly 15 minutes and drops the passphrase', () => {
    expect(AUTO_LOCK_MS).toBe(15 * 60 * 1000);
    const s = createVaultSession();
    s.unlock('correct horse battery');
    vi.advanceTimersByTime(AUTO_LOCK_MS - 1);
    expect(s.isUnlocked()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(s.isUnlocked()).toBe(false);
    expect(s.getPassphrase()).toBeNull();
    expect(s.remainingMs()).toBe(0);
  });

  it('tracks key material and decrypted values only until the session locks', () => {
    const s = createVaultSession();
    const kek = {} as CryptoKey;
    const dek = {} as CryptoKey;
    const payload = new Uint8Array([7, 8, 9]);

    s.beginUnlock();
    expect(s.getState()).toBe('unlocking');
    s.unlock('correct horse battery', { kek, dek });
    s.setDecryptedPayload(payload);
    s.setDecryptedFields({ identifier: 'memory-only' });
    expect(s.getState()).toBe('unlocked');
    expect(s.getKek()).toBe(kek);
    expect(s.getDek()).toBe(dek);
    expect(s.getDecryptedPayload()).toBe(payload);
    expect(s.getDecryptedFields()).toEqual({ identifier: 'memory-only' });

    s.beginRewrap();
    expect(s.getState()).toBe('rewrapping');
    s.completeRewrap('new passphrase');
    expect(s.getState()).toBe('unlocked');
    s.lock();
    expect(s.getState()).toBe('locked');
    expect(s.getPassphrase()).toBeNull();
    expect(s.getKek()).toBeNull();
    expect(s.getDek()).toBeNull();
    expect(s.getDecryptedPayload()).toBeNull();
    expect(s.getDecryptedFields()).toBeNull();
    expect(payload).toEqual(new Uint8Array([0, 0, 0]));
  });

  it('counts activity: touch restarts the clock, so a busy session stays open', () => {
    const s = createVaultSession();
    s.unlock('correct horse battery');
    vi.advanceTimersByTime(AUTO_LOCK_MS - 1000);
    s.touch();
    vi.advanceTimersByTime(AUTO_LOCK_MS - 1000);
    expect(s.isUnlocked()).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(s.isUnlocked()).toBe(false);
  });

  it('reports the time left, and touch does nothing while locked', () => {
    const s = createVaultSession();
    s.touch();
    expect(s.isUnlocked()).toBe(false);
    s.unlock('correct horse battery');
    vi.advanceTimersByTime(60_000);
    expect(s.remainingMs()).toBe(AUTO_LOCK_MS - 60_000);
  });

  it('notifies subscribers once per change, and not after unsubscribing', () => {
    const s = createVaultSession();
    const calls: string[] = [];
    const off = s.subscribe(() => calls.push(s.isUnlocked() ? 'unlocked' : 'locked'));
    s.unlock('correct horse battery');
    s.unlock('correct horse battery'); // already unlocked: not a change
    s.lock();
    s.lock(); // already locked: not a change
    vi.advanceTimersByTime(AUTO_LOCK_MS * 2); // no stray timer fires after a manual lock
    expect(calls).toEqual(['unlocked', 'locked']);
    off();
    s.unlock('correct horse battery');
    expect(calls).toHaveLength(2);
  });

  it('notifies when the timer locks it', () => {
    const s = createVaultSession({ autoLockMs: 1000 });
    const listener = vi.fn();
    s.subscribe(listener);
    s.unlock('correct horse battery');
    vi.advanceTimersByTime(1000);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('refuses an empty passphrase, and re-unlocking replaces the passphrase', () => {
    const s = createVaultSession();
    expect(() => s.unlock('')).toThrow(RangeError);
    expect(() => s.unlock(5 as unknown as string)).toThrow(RangeError);
    s.unlock('first passphrase');
    s.unlock('second passphrase');
    expect(s.getPassphrase()).toBe('second passphrase');
  });

  it('never writes the passphrase to web storage or cookies', () => {
    const store = new Map<string, string>();
    const fake = { setItem: (k: string, v: string) => store.set(k, v), getItem: (k: string) => store.get(k) ?? null };
    vi.stubGlobal('localStorage', fake);
    vi.stubGlobal('sessionStorage', fake);
    vi.stubGlobal('document', { cookie: '' });
    vaultSession.unlock('correct horse battery');
    expect(store.size).toBe(0);
    expect((globalThis as unknown as { document: { cookie: string } }).document.cookie).toBe('');
    vaultSession.lock();
    vi.unstubAllGlobals();
  });

  it('accepts injected timers', () => {
    const fired: Array<() => void> = [];
    const cleared: unknown[] = [];
    const s = createVaultSession({ autoLockMs: 50, setTimer: (fn) => (fired.push(fn), fired.length), clearTimer: (h) => cleared.push(h), now: () => 1000 });
    s.unlock('correct horse battery');
    expect(s.remainingMs()).toBe(50);
    s.touch();
    expect(cleared).toEqual([1]);
    fired[1]();
    expect(s.isUnlocked()).toBe(false);
  });
});

describe('passphrase header codec', () => {
  it('round-trips any passphrase, including non-Latin characters', () => {
    for (const p of ['correct horse battery', 'pässwörd-日本語-🔐', 'a'.repeat(256)]) {
      const encoded = encodePassphraseHeader(p);
      expect(encoded).toMatch(/^[A-Za-z0-9+/]+=*$/);
      expect(readPassphraseHeader(new Headers({ [PASSPHRASE_HEADER]: encoded }))).toBe(p);
    }
  });

  it('returns null for a missing, empty, oversized, malformed or non-UTF-8 header', () => {
    expect(readPassphraseHeader(new Headers())).toBeNull();
    expect(readPassphraseHeader(new Headers({ [PASSPHRASE_HEADER]: '' }))).toBeNull();
    expect(readPassphraseHeader(new Headers({ [PASSPHRASE_HEADER]: 'A'.repeat(1025) }))).toBeNull();
    expect(readPassphraseHeader(new Headers({ [PASSPHRASE_HEADER]: '%%%' }))).toBeNull();
    expect(readPassphraseHeader(new Headers({ [PASSPHRASE_HEADER]: btoa(String.fromCharCode(0xff, 0xfe, 0xfd)) }))).toBeNull();
  });
});
