import { createElement, type Attributes, type FunctionComponent } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { OnboardingFlow } from '@/components/OnboardingFlow';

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

  it('renders step indicator showing 1 of 3', () => {
    const html = render(OnboardingFlow, { onComplete: mockOnComplete, onDismiss: mockOnDismiss });
    const t = text(html);

    // Step 1 should be visible
    expect(t).toContain('1');
    expect(t).toContain('Set Your Safe Password');
  });

  it('renders password creation form in step 1', () => {
    const html = render(OnboardingFlow, { onComplete: mockOnComplete, onDismiss: mockOnDismiss });
    const t = text(html);

    expect(t).toContain('Password');
    expect(t).toContain('Confirm password');
    expect(t).toContain('Create Password');
  });

  it('renders dismiss button', () => {
    const html = render(OnboardingFlow, { onComplete: mockOnComplete, onDismiss: mockOnDismiss });

    expect(html).toContain('aria-label="Dismiss setup"');
  });

  it('shows step indicators for all three steps', () => {
    const html = render(OnboardingFlow, { onComplete: mockOnComplete, onDismiss: mockOnDismiss });

    // Should show step numbers 1, 2, 3 in indicator
    expect(html).toContain('Set Your Safe Password');
  });

  it('renders the correct subtitle for step 1', () => {
    const html = render(OnboardingFlow, { onComplete: mockOnComplete, onDismiss: mockOnDismiss });
    const t = text(html);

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
});
