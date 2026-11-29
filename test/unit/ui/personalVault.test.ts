// The Personal Vault UI, server-rendered: what a visitor sees before unlocking, and the accessibility
// contract of the tabs and the unlock dialog. Client behavior (timers, fetch) is covered by
// vaultSession.test.ts and the integration tests; effects do not run in a server render.
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DashboardTabs } from '@/components/DashboardTabs';
import { PersonalVault } from '@/components/PersonalVault';
import { VaultUnlockModal } from '@/components/VaultUnlockModal';
import { AUTO_LOCK_MS } from '@/lib/documents/types';

const text = (html: string): string => html.replace(/<!-- -->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

describe('PersonalVault (locked)', () => {
  const html = renderToString(createElement(PersonalVault));

  it('shows the locked state with an unlock button, and no document data or upload form', () => {
    expect(text(html)).toContain('Personal Vault is locked');
    expect(text(html)).toContain('Unlock Safe');
    expect(html).not.toContain('type="file"');
    expect(html).not.toContain('data-document-id');
    expect(html).not.toContain('Lock Safe');
  });

  it('names the region for assistive technology', () => {
    expect(html).toMatch(/<section[^>]*aria-labelledby="vault-title"/);
    expect(html).toContain('id="vault-title"');
  });
});

describe('DashboardTabs', () => {
  const html = renderToString(createElement(DashboardTabs, { receipts: createElement('p', null, 'RECEIPTS-PANEL'), vault: createElement('p', null, 'VAULT-PANEL') }));

  it('is a tablist with two tabs, the receipts tab selected first', () => {
    expect(html).toContain('role="tablist"');
    expect(html).toMatch(/id="tab-receipts"[^>]*aria-selected="true"|aria-selected="true"[^>]*id="tab-receipts"/);
    expect(html).toMatch(/id="tab-vault"[^>]*aria-selected="false"|aria-selected="false"[^>]*id="tab-vault"/);
    expect(text(html)).toContain('Personal Vault');
  });

  it('keeps both panels in the page, hiding the inactive one, and links each to its tab', () => {
    expect(html).toContain('RECEIPTS-PANEL');
    expect(html).toContain('VAULT-PANEL');
    expect(html).toMatch(/id="panel-vault"[^>]*hidden|hidden[^>]*id="panel-vault"/);
    expect(html).not.toMatch(/id="panel-receipts"[^>]*hidden/);
    expect(html).toContain('aria-controls="panel-vault"');
    expect(html).toContain('aria-labelledby="tab-vault"');
  });

  it('puts only the selected tab in the tab order (roving tabindex)', () => {
    expect(html).toMatch(/id="tab-receipts"[^>]*tabindex="0"|tabindex="0"[^>]*id="tab-receipts"/);
    expect(html).toMatch(/id="tab-vault"[^>]*tabindex="-1"|tabindex="-1"[^>]*id="tab-vault"/);
  });
});

describe('VaultUnlockModal', () => {
  const html = renderToString(createElement(VaultUnlockModal, { onClose: () => undefined }));

  it('is a labelled modal dialog with a password field that is never prefilled', () => {
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-labelledby="unlock-title"');
    expect(html).toContain('aria-describedby="unlock-help"');
    expect(html).toMatch(/type="password"/);
    expect(html).not.toMatch(/type="password"[^>]*value="[^"]+"/);
    expect(html).toContain('for="vault-passphrase"');
  });

  it('states the auto-lock time and offers a way out', () => {
    expect(AUTO_LOCK_MS / 60_000).toBe(15);
    expect(text(html)).toContain('Unlock Safe');
    expect(text(html)).toContain('Vault Password');
    expect(html).toContain('aria-label="Close"');
    expect(text(html)).toContain('Cancel');
  });
});

describe('the Vault Password stays in the browser', () => {
  const source = (name: string): string => fs.readFileSync(path.join(process.cwd(), 'components', name), 'utf8');

  it('unlocks and sets up through the stored key record, never by making a fresh key in memory', () => {
    for (const name of ['VaultUnlockModal.tsx', 'OnboardingFlow.tsx']) {
      expect(source(name), name).toContain('unlockSafe(passphrase)');
      expect(source(name), name).not.toContain('createVaultEnvelope');
    }
  });

  it('lists, reveals and downloads without sending a password to the server', () => {
    const vault = source('PersonalVault.tsx');
    expect(vault).toContain('listVaultDocuments()');
    expect(vault).toContain('revealVaultDocument(');
    expect(vault).toContain('downloadVaultDocument(');
    expect(vault).not.toContain('JSON.stringify({ passphrase');
    for (const name of fs.readdirSync(path.join(process.cwd(), 'components'))) {
      if (/\.tsx?$/.test(name)) expect(source(name), name).not.toMatch(/X-Vault-Passphrase|encodePassphraseHeader/);
    }
  });
});
