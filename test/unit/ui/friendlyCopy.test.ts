import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams() }));

import { AskBar } from '@/components/AskBar';
import { DropZone } from '@/components/DropZone';
import { EmptyVaultWelcome, WELCOME_STEPS } from '@/components/EmptyVaultWelcome';
import { PersonalVault, displayDocumentTitle, displayMaskedIdentifier, UNTITLED_DOCUMENT } from '@/components/PersonalVault';
import { SiteHeader } from '@/components/SiteHeader';

const visibleText = (html: string): string => html.replace(/<!-- -->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

describe('friendly dashboard copy', () => {
  it('uses a plain-language subtitle and Ask helper', () => {
    const header = renderToString(createElement(SiteHeader));
    const ask = renderToString(createElement(AskBar));
    expect(visibleText(header)).toContain('Your private safe for bills, warranties, and important IDs');
    expect(visibleText(ask)).toContain('Ask a question about your receipts, warranties, or expiry dates.');
  });

  it('describes uploads without exposing the watched-folder path', () => {
    const upload = renderToString(createElement(DropZone));
    const text = visibleText(upload);
    expect(text).toContain('Drop a PDF or photo here, or choose a file');
    expect(text).not.toContain('inbox-drop');
  });
});

describe('friendly empty-state welcome', () => {
  it('explains the three first steps without a filesystem path', () => {
    const html = renderToString(createElement(EmptyVaultWelcome));
    const text = visibleText(html);
    expect(WELCOME_STEPS).toEqual([
      'Drop a receipt or ID',
      'KeepSafe organizes dates automatically',
      'Get reminders before anything expires',
    ]);
    expect(text).toContain('1. Drop a receipt or ID');
    expect(text).toContain('2. KeepSafe organizes dates automatically');
    expect(text).toContain('3. Get reminders before anything expires');
    expect(text).not.toContain('inbox-drop');
    expect(html).toContain('aria-labelledby="welcome-title"');
  });
});

describe('Personal Vault display labels', () => {
  it('uses everyday password and document labels', () => {
    const locked = renderToString(createElement(PersonalVault));
    const source = fs.readFileSync(path.join(process.cwd(), 'components', 'PersonalVault.tsx'), 'utf8');
    expect(visibleText(locked)).toContain('Unlock Safe');
    expect(locked).not.toContain('Passphrase');
    expect(source).toContain('Vault Password');
    expect(source).toContain('Change Password');
    expect(source).toContain('Add a Document');
  });

  it('replaces blank, generic, and unreadable document titles for people', () => {
    for (const title of ['', 'Document', 'passport', '�� ##', '□□□']) {
      expect(displayDocumentTitle(title)).toBe(UNTITLED_DOCUMENT);
    }
    expect(displayDocumentTitle('Asha Verma — Passport')).toBe('Asha Verma — Passport');
  });

  it('does not show transport placeholders as masked identifiers', () => {
    expect(displayMaskedIdentifier('[REDACTED]')).toBeNull();
    expect(displayMaskedIdentifier(null)).toBeNull();
    expect(displayMaskedIdentifier('XXXX4567')).toBe('XXXX4567');
  });
});
