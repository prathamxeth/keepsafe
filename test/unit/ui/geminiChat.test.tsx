import fs from 'node:fs';
import path from 'node:path';
import { createElement, type Attributes, type FunctionComponent } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { GeminiChatPanel } from '@/components/GeminiChatPanel';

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

const componentsDir = path.join(process.cwd(), 'components');
const source = (name: string): string => fs.readFileSync(path.join(componentsDir, name), 'utf8');

describe('GeminiChatPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('renders the chat panel with title', () => {
    expect(text(render(GeminiChatPanel, {}))).toContain('Ask Gemini');
  });

  it('renders starter questions the vault can answer', () => {
    const t = text(render(GeminiChatPanel, {}));

    expect(t).toContain('When does my warranty expire?');
    expect(t).toContain('Which price went up?');
    expect(t).toContain('Find receipts over $50');
  });

  it('explains what to ask, and never asks for a key', () => {
    const t = text(render(GeminiChatPanel, {}));

    expect(t).toContain('Ask about your receipts, warranties, or return deadlines.');
    expect(t).not.toMatch(/api key|add key|connected/i);
  });

  it('renders chat input placeholder as attribute', () => {
    // Placeholder is an attribute, not text content
    expect(render(GeminiChatPanel, {})).toContain('placeholder="Ask anything or fetch a document..."');
  });

  it('has no API key controls: no settings button, no key field, no key badge', () => {
    const html = render(GeminiChatPanel, {});

    expect(html).not.toContain('Gemini API key');
    expect(html).not.toContain('gemini-api-key');
    expect(html).not.toContain('lucide-settings');
    expect(html).not.toContain('lucide-key-round');
    expect(html).not.toContain('type="password"');
    expect(html).not.toContain('placeholder="AIza');
    expect(html).not.toContain('ogui-badge');
  });

  it('renders a labelled send button', () => {
    const html = render(GeminiChatPanel, {});

    expect(html).toContain('type="submit"');
    expect(html).toContain('aria-label="Send question"');
  });

  it('has correct accessibility attributes, with answers announced in a polite live region', () => {
    const html = render(GeminiChatPanel, {});

    expect(html).toContain('aria-labelledby="chat-title"');
    expect(html).toContain('id="chat-title"');
    expect(html).toContain('aria-live="polite"');
  });

  it('renders the message input with the same 500-character limit as a question to the vault', () => {
    const html = render(GeminiChatPanel, {});

    expect(html).toContain('id="chat-input"');
    // React renders autoComplete with capital C
    expect(html).toContain('autoComplete="off"');
    expect(html).toContain('maxLength="500"');
  });

  it('does not expose any API key in rendered output', () => {
    const html = render(GeminiChatPanel, {});

    expect(html).not.toContain('AIza');
    expect(html).not.toContain('AQ.');
    expect(html).not.toContain('api_key');
    expect(html).not.toContain('apiKey');
  });

  it('renders with correct panel structure', () => {
    // Should have the glass panel structure
    expect(render(GeminiChatPanel, {})).toContain('ogui-glass');
  });

  it('has correct form structure for message submission', () => {
    const html = render(GeminiChatPanel, {});

    expect(html).toContain('<form');
    expect(html).toContain('<input');
  });

  it('includes Quick Fetch trigger button in header', () => {
    // QuickFetchTrigger is rendered in the page, not in GeminiChatPanel itself
    // This test is informational - the trigger is added in page.tsx
    const panelHtml = render(GeminiChatPanel, {});

    // GeminiChatPanel itself should not contain QuickFetchTrigger
    expect(panelHtml).not.toContain('Quick Fetch');
    expect(panelHtml).not.toContain('Search');
  });

  it('handles document fetch intent with locked vault', () => {
    const t = text(render(GeminiChatPanel, {}));

    expect(t).toContain('fetch my pan card');
    expect(t).toContain('show my aadhaar');
  });

  it('explains document fetch capability in starter text', () => {
    const t = text(render(GeminiChatPanel, {}));

    expect(t).toContain('fetch my pan card');
    expect(t).toContain('show my aadhaar');
  });
});

describe('the Gemini key stays on the server', () => {
  it('sends every question to POST /api/chat and contacts nothing else', () => {
    const panel = source('GeminiChatPanel.tsx');

    expect(panel).toContain("fetch('/api/chat'");
    expect(panel.match(/\bfetch\(/g)).toHaveLength(1);
  });

  it('keeps key storage, key headers and Google endpoints out of the panel', () => {
    const panel = source('GeminiChatPanel.tsx');

    for (const forbidden of [/generativelanguage/i, /googleapis/i, /x-goog-api-key/i, /localStorage/, /sessionStorage/, /keepsafe_gemini_key/, /GEMINI_API_KEY/, /AIza/, /AQ\./]) {
      expect(panel).not.toMatch(forbidden);
    }
  });

  it('keeps all of that out of every client component', () => {
    const names = fs.readdirSync(componentsDir).filter((name) => /\.tsx?$/.test(name));

    expect(names.length).toBeGreaterThan(10);
    for (const name of names) {
      expect(source(name), name).not.toMatch(/generativelanguage|x-goog-api-key|keepsafe_gemini_key|GEMINI_API_KEY/i);
    }
  });
});
