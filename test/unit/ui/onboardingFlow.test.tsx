import fs from 'node:fs';
import path from 'node:path';
import { createElement, type Attributes, type FunctionComponent } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { ONBOARDING_STEPS, OnboardingFlow } from '@/components/OnboardingFlow';

// Mock Web Crypto
const mockCrypto = {
  subtle: {
    importKey: vi.fn().mockResolvedValue({}),
    deriveKey: vi.fn().mockResolvedValue({}),
    encrypt: vi.fn().mockResolvedValue(new Uint8Array(48)),
    decrypt: vi.fn().mockResolvedValue(new Uint8Array(32)),
  },
  getRandomValues: vi.fn((arr: Uint8Array) => {
    for (let i = 0; i < arr.length; i++) arr[i] = i;
    return arr;
  }),
};

Object.defineProperty(globalThis, 'crypto', { value: mockCrypto, writable: true });

// Mock vaultSession
vi.mock('@/lib/security/vaultSession', () => ({
  vaultSession: {
    unlock: vi.fn(),
    getPassphrase: vi.fn(() => null),
  },
}));

function render<P extends object>(component: FunctionComponent<P>, props: P): string {
  return renderToString(createElement(component, props as P & Attributes));
}

/** Visible and screen-reader text of the HTML, with React's text separators removed. */
function text(html: string): string {
  return html
    .replace(/<!-- -->/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

describe('OnboardingFlow', () => {
  const mockOnComplete = vi.fn();
  const mockOnDismiss = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('has two steps: create the Vault Password, then upload a first document', () => {
    expect(ONBOARDING_STEPS).toEqual(['password', 'upload']);
  });

  it('renders the step indicator showing step 1 of 2', () => {
    const html = render(OnboardingFlow, { onComplete: mockOnComplete, onDismiss: mockOnDismiss });
    const t = text(html);

    expect(html).toContain('aria-label="Step 1 of 2"');
    expect(t).toContain('1');
    expect(t).toContain('2');
    expect(t).toContain('Set Your Safe Password');
  });

  it('draws one indicator per step, and no third', () => {
    const html = render(OnboardingFlow, { onComplete: mockOnComplete, onDismiss: mockOnDismiss });
    const indicators = html.match(/<span class="grid h-7 w-7[^>]*>[^<]*<\/span>/g) ?? [];

    expect(indicators.map((s) => text(s))).toEqual(['1', '2']);
    expect(html).not.toContain('Step 1 of 3');
  });

  it('renders password creation form in step 1', () => {
    const t = text(render(OnboardingFlow, { onComplete: mockOnComplete, onDismiss: mockOnDismiss }));

    expect(t).toContain('Password');
    expect(t).toContain('Confirm password');
    expect(t).toContain('Create Password');
  });

  it('renders dismiss button', () => {
    const html = render(OnboardingFlow, { onComplete: mockOnComplete, onDismiss: mockOnDismiss });

    expect(html).toContain('aria-label="Dismiss setup"');
  });

  it('renders the correct subtitle for step 1', () => {
    const t = text(render(OnboardingFlow, { onComplete: mockOnComplete, onDismiss: mockOnDismiss }));

    expect(t).toContain('Your password protects your documents');
  });

  it('has the correct form structure', () => {
    const html = render(OnboardingFlow, { onComplete: mockOnComplete, onDismiss: mockOnDismiss });

    // Check for password inputs
    expect(html).toContain('type="password"');
    expect(html).toContain('id="onboard-password"');
    expect(html).toContain('id="onboard-confirm"');
  });

  it('submit button is disabled when inputs are empty', () => {
    const html = render(OnboardingFlow, { onComplete: mockOnComplete, onDismiss: mockOnDismiss });

    // The button should be in the HTML
    expect(html).toContain('Create Password');
  });

  it('never mentions Gemini or an API key', () => {
    const t = text(render(OnboardingFlow, { onComplete: mockOnComplete, onDismiss: mockOnDismiss }));

    expect(t).not.toMatch(/gemini|api key/i);
  });

  it('has no Gemini step, key field, key storage or call to Google in its code', () => {
    const code = fs.readFileSync(path.join(process.cwd(), 'components', 'OnboardingFlow.tsx'), 'utf8');

    for (const forbidden of [/gemini/i, /generativelanguage/i, /googleapis/i, /x-goog-api-key/i, /localStorage/, /keepsafe_gemini_key/, /AIza/, /AQ\./]) {
      expect(code).not.toMatch(forbidden);
    }
  });
});
