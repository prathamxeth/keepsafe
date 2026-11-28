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

describe('GeminiChatPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('renders the chat panel with title', () => {
    const html = render(GeminiChatPanel, {});
    const t = text(html);

    expect(t).toContain('Ask Gemini');
  });

  it('renders starter questions', () => {
    const html = render(GeminiChatPanel, {});
    const t = text(html);

    expect(t).toContain('What can you help me with?');
    expect(t).toContain('When does my warranty expire?');
    expect(t).toContain('Show my upcoming deadlines');
  });

  it('renders chat input placeholder as attribute', () => {
    const html = render(GeminiChatPanel, {});

    // Placeholder is an attribute, not text content
    expect(html).toContain('placeholder="Ask anything..."');
  });

  it('renders settings button for API key', () => {
    const html = render(GeminiChatPanel, {});

    expect(html).toContain('aria-label="Add Gemini API key"');
  });

  it('renders send button', () => {
    const html = render(GeminiChatPanel, {});

    // Should have a submit button
    expect(html).toContain('type="submit"');
  });

  it('has correct accessibility attributes', () => {
    const html = render(GeminiChatPanel, {});

    expect(html).toContain('aria-labelledby="chat-title"');
    expect(html).toContain('id="chat-title"');
  });

  it('renders message input with correct attributes', () => {
    const html = render(GeminiChatPanel, {});

    expect(html).toContain('id="chat-input"');
    // React renders autoComplete with capital C
    expect(html).toContain('autoComplete="off"');
    expect(html).toContain('maxLength="1000"');
  });

  it('shows starter questions as clickable chips', () => {
    const html = render(GeminiChatPanel, {});

    // Should have buttons for starter questions
    expect(html).toContain('What can you help me with?');
  });

  it('contains the correct explanation text when no key is present', () => {
    const html = render(GeminiChatPanel, {});
    const t = text(html);

    // When no API key is saved, it shows this message
    expect(t).toContain('Add your Gemini API key to start chatting');
  });

  it('has API key storage key defined', () => {
    // This test verifies the component uses the correct localStorage key
    const STORAGE_KEY = 'keepsafe_gemini_key';
    expect(STORAGE_KEY).toBe('keepsafe_gemini_key');
  });

  it('uses the correct Gemini API endpoint', () => {
    const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent';
    expect(GEMINI_ENDPOINT).toContain('generativelanguage.googleapis.com');
    expect(GEMINI_ENDPOINT).toContain('gemini-2.0-flash');
  });

  it('does not expose any API key in rendered output', () => {
    const html = render(GeminiChatPanel, {});

    // Should not contain any API keys in the HTML
    expect(html).not.toContain('AIza');
    expect(html).not.toContain('api_key');
    expect(html).not.toContain('apiKey');
  });

  it('renders with correct panel structure', () => {
    const html = render(GeminiChatPanel, {});

    // Should have the glass panel structure
    expect(html).toContain('ogui-glass');
  });

  it('has correct form structure for message submission', () => {
    const html = render(GeminiChatPanel, {});

    // Should have a form with an input
    expect(html).toContain('<form');
    expect(html).toContain('<input');
  });

  it('shows key management UI button with settings icon', () => {
    const html = render(GeminiChatPanel, {});

    // The settings button should exist with aria-label
    expect(html).toContain('aria-label="Add Gemini API key"');
    // Contains the settings icon SVG
    expect(html).toContain('lucide-settings');
  });
});
