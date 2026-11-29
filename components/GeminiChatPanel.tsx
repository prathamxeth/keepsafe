'use client';

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import Link from 'next/link';
import { Badge, Button, Glass, Input } from 'open-glass-ui';
import { motion, AnimatePresence } from 'motion/react';
import { KeyRound, LoaderCircle, MessageSquareText, Send, Settings, TriangleAlert, X } from 'lucide-react';
import { MAX_QUESTION_LENGTH } from '@/lib/ask/parseQuestion';
import type { AskResponse } from '@/lib/ask/types';
import { vaultSession } from '@/lib/security/vaultSession';

const STORAGE_KEY = 'keepsafe_gemini_key';
const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent';
const GEMINI_KEY_VERIFY_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent';

interface ReceiptCitation {
  receiptId: number;
  merchant: string | null;
  href: string;
}

interface Message {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  followUps?: string[];
  /** Present only on answers grounded in the local vault (no Gemini key configured). */
  citations?: ReceiptCitation[];
}

interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
}

function isAskResponse(value: unknown): value is AskResponse {
  const v = value as AskResponse;
  return typeof v === 'object' && v !== null && (v.status === 'answered' || v.status === 'not_found') && typeof v.answer === 'string' && Array.isArray(v.citations);
}

interface VaultAnswer {
  text: string;
  citations: ReceiptCitation[];
}

/**
 * Answers a question straight from the local vault via POST /api/ask: grounded in stored receipts,
 * cited, no external secret header, and no secret value is sent to the server. Used as the chat's
 * out-of-the-box path whenever no Gemini key is configured.
 */
async function askVault(question: string): Promise<VaultAnswer> {
  const res = await fetch('/api/ask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question }),
  });
  vaultSession.touch();
  const body: unknown = await res.json().catch(() => null);

  if (!isAskResponse(body)) {
    if ((body as { error?: string } | null)?.error === 'ungrounded_answer') throw new Error('UNGROUNDED_ANSWER');
    if (res.status === 400) throw new Error('INVALID_QUESTION');
    throw new Error('VAULT_REQUEST_FAILED');
  }

  const citations = new Map<number, ReceiptCitation>();
  for (const citation of body.citations) {
    if (citation.kind !== 'receipt' || citation.receipt_id === null || citations.has(citation.receipt_id)) continue;
    citations.set(citation.receipt_id, {
      receiptId: citation.receipt_id,
      merchant: citation.merchant,
      href: `/receipts/${citation.receipt_id}`,
    });
  }

  return { text: body.answer, citations: [...citations.values()] };
}

interface ChatState {
  kind: 'idle' | 'loading' | 'error';
  message?: string;
}

const STARTER_QUESTIONS = [
  'What can you help me with?',
  'When does my warranty expire?',
  'Show my upcoming deadlines',
];

function generateId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function parseFollowUps(text: string): { main: string; followUps: string[] } {
  // Look for follow-up questions at the end, formatted as a list
  const lines = text.split('\n');
  const followUps: string[] = [];
  const mainLines: string[] = [];
  let inFollowUps = false;

  for (const line of lines) {
    const trimmed = line.trim();
    // Check for numbered list items at the end (1. 2. 3. pattern)
    if (/^\d+\.\s+.+\?$/.test(trimmed) && !inFollowUps) {
      inFollowUps = true;
    }

    if (inFollowUps && /^\d+\.\s+.+\?$/.test(trimmed)) {
      followUps.push(trimmed.replace(/^\d+\.\s+/, ''));
    } else if (inFollowUps && trimmed === '') {
      // Skip empty lines in follow-up section
    } else {
      if (!inFollowUps) {
        mainLines.push(line);
      }
    }
  }

  // If we found follow-ups, return them; otherwise generate some based on context
  if (followUps.length >= 3) {
    return { main: mainLines.join('\n').trim(), followUps: followUps.slice(0, 3) };
  }

  // Generate contextual follow-ups based on the response
  const lower = text.toLowerCase();
  const generated: string[] = [];

  if (lower.includes('warranty') || lower.includes('expire')) {
    generated.push('When does my warranty expire?');
  }
  if (lower.includes('receipt') || lower.includes('bill')) {
    generated.push('Show my recent receipts');
  }
  if (lower.includes('deadline') || lower.includes('return')) {
    generated.push('What deadlines are coming up?');
  }

  // Fill with defaults if needed
  while (generated.length < 3) {
    const defaults = ['Tell me more', 'What else can you do?', 'Show my documents'];
    for (const d of defaults) {
      if (!generated.includes(d) && generated.length < 3) {
        generated.push(d);
      }
    }
  }

  return { main: mainLines.join('\n').trim(), followUps: generated.slice(0, 3) };
}

/** Gemini-powered chat with suggested follow-up questions. */
export function GeminiChatPanel() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [state, setState] = useState<ChatState>({ kind: 'idle' });
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [showKeyInput, setShowKeyInput] = useState(false);
  const [keyInput, setKeyInput] = useState('');
  const [keyStatus, setKeyStatus] = useState<'idle' | 'verifying' | 'valid' | 'invalid'>('idle');

  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Load API key from localStorage on mount
  useEffect(() => {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored && stored.startsWith('AIza')) {
      setApiKey(stored);
    }
  }, []);

  // Scroll to bottom when messages change
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  async function sendToGemini(userMessage: string): Promise<string> {
    if (!apiKey) {
      throw new Error('NO_API_KEY');
    }

    // Build conversation history for context
    const contents: Array<{ role: string; parts: Array<{ text: string }> }> = [];

    // Add previous messages for context (last 10 to avoid token limits)
    const recentMessages = messages.slice(-10);
    for (const msg of recentMessages) {
      contents.push({
        role: msg.role === 'user' ? 'user' : 'model',
        parts: [{ text: msg.text }],
      });
    }

    // Add the new user message
    contents.push({ role: 'user', parts: [{ text: userMessage }] });

    const res = await fetch(GEMINI_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({ contents }),
    });

    if (res.status === 400 || res.status === 403) {
      throw new Error('INVALID_API_KEY');
    }
    if (res.status === 429) {
      throw new Error('RATE_LIMITED');
    }
    if (!res.ok) {
      throw new Error('REQUEST_FAILED');
    }

    const data = (await res.json()) as GeminiResponse;
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text;

    if (!text) {
      throw new Error('EMPTY_RESPONSE');
    }

    return text;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const trimmed = input.trim();
    if (trimmed === '' || state.kind === 'loading') return;

    const userMessage: Message = { id: generateId(), role: 'user', text: trimmed };
    setMessages((prev) => [...prev, userMessage]);
    setInput('');
    setState({ kind: 'loading' });

    // With no Gemini key configured, answer straight from the local vault instead of asking for
    // one: the chat works immediately, with a grounded, cited answer from /api/ask. Adding a key
    // later switches later questions to Gemini.
    if (apiKey === null) {
      try {
        const { text, citations } = await askVault(trimmed);
        const assistantMessage: Message = { id: generateId(), role: 'assistant', text, citations };
        setMessages((prev) => [...prev, assistantMessage]);
        setState({ kind: 'idle' });
      } catch (err) {
        const error = err as Error;
        if (error.message === 'UNGROUNDED_ANSWER') {
          setState({ kind: 'error', message: 'The answer could not be checked against your receipts, so it is not shown.' });
        } else if (error.message === 'INVALID_QUESTION') {
          setState({ kind: 'error', message: `Ask a question of 1 to ${MAX_QUESTION_LENGTH} characters.` });
        } else {
          setState({ kind: 'error', message: 'Could not reach the vault. Please check your connection.' });
        }
      }
      return;
    }

    try {
      const response = await sendToGemini(trimmed);
      const { main, followUps } = parseFollowUps(response);

      const assistantMessage: Message = {
        id: generateId(),
        role: 'assistant',
        text: main,
        followUps,
      };
      setMessages((prev) => [...prev, assistantMessage]);
      setState({ kind: 'idle' });
    } catch (err) {
      const error = err as Error;
      if (error.message === 'INVALID_API_KEY') {
        setState({ kind: 'error', message: 'That API key is invalid. Please check and try again.' });
        setShowKeyInput(true);
      } else if (error.message === 'RATE_LIMITED') {
        setState({ kind: 'error', message: 'You have reached the rate limit. Please wait a moment.' });
      } else {
        setState({ kind: 'error', message: 'Could not reach Gemini. Please check your connection.' });
      }
    }
  }

  function handleFollowUpClick(question: string): void {
    setInput(question);
    inputRef.current?.focus();
  }

  async function handleSaveKey(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const trimmed = keyInput.trim();

    if (!trimmed.startsWith('AIza')) {
      setKeyStatus('invalid');
      return;
    }

    setKeyStatus('verifying');

    try {
      const res = await fetch(GEMINI_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': trimmed },
        body: JSON.stringify({ contents: [{ parts: [{ text: 'Hi' }] }] }),
      });

      if (res.ok || res.status === 429) {
        localStorage.setItem(STORAGE_KEY, trimmed);
        setApiKey(trimmed);
        setKeyInput('');
        setShowKeyInput(false);
        setKeyStatus('valid');
        setState({ kind: 'idle' });
      } else {
        setKeyStatus('invalid');
      }
    } catch {
      // Network error - save key anyway
      localStorage.setItem(STORAGE_KEY, trimmed);
      setApiKey(trimmed);
      setKeyInput('');
      setShowKeyInput(false);
      setKeyStatus('valid');
      setState({ kind: 'idle' });
    }
  }

  function handleRemoveKey(): void {
    localStorage.removeItem(STORAGE_KEY);
    setApiKey(null);
    setShowKeyInput(false);
    setKeyInput('');
    setKeyStatus('idle');
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      const form = event.currentTarget.form;
      if (form) {
        form.requestSubmit();
      }
    }
  }

  const hasKey = apiKey !== null;
  const isEmpty = messages.length === 0;

  return (
    <Glass as="section" aria-labelledby="chat-title" className="panel flex flex-col p-5">
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <h2 id="chat-title" className="panel-title">
            <MessageSquareText aria-hidden="true" className="h-4 w-4 text-[#2F639D]" />
            Ask Gemini
          </h2>
          {hasKey ? (
            <Badge tone="positive" className="!text-xs">Connected</Badge>
          ) : (
            <Badge tone="neutral" className="!text-xs">Add Key</Badge>
          )}
        </div>
        <Button
          type="button"
          variant="quiet"
          onClick={() => setShowKeyInput(!showKeyInput)}
          aria-label={hasKey ? 'Update Gemini API key' : 'Add Gemini API key'}
          className="!p-1.5"
        >
          {hasKey ? <KeyRound aria-hidden="true" className="h-4 w-4 text-[#0A6B47]" /> : <Settings aria-hidden="true" className="h-4 w-4 text-[#5B6E87]" />}
        </Button>
      </div>

      {/* API Key input panel */}
      <AnimatePresence>
        {showKeyInput && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden"
          >
            <form onSubmit={handleSaveKey} className="mt-3 space-y-2 rounded-xl border border-[#9BA4B2]/45 bg-white/55 p-3">
              <div className="flex items-center justify-between">
                <label htmlFor="gemini-api-key" className="text-xs font-medium text-[#334A66]">
                  Gemini API Key
                </label>
                {hasKey && (
                  <Button type="button" variant="quiet" onClick={handleRemoveKey} className="!p-1 !text-xs !text-[#C42B45]">
                    Remove
                  </Button>
                )}
              </div>
              <div className="flex gap-2">
                <Input
                  id="gemini-api-key"
                  type="password"
                  value={keyInput}
                  onChange={(e) => {
                    setKeyInput(e.target.value);
                    setKeyStatus('idle');
                  }}
                  placeholder="AIza..."
                  autoComplete="off"
                  maxLength={100}
                  disabled={keyStatus === 'verifying'}
                  className="!flex-1 !rounded-lg !py-1.5 !text-sm"
                />
                <Button type="submit" variant="primary" disabled={keyStatus === 'verifying' || keyInput.length < 5} className="!px-3">
                  {keyStatus === 'verifying' ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : 'Save'}
                </Button>
              </div>
              {keyStatus === 'invalid' && (
                <p className="flex items-center gap-1.5 text-xs text-[#C42B45]">
                  <TriangleAlert aria-hidden="true" className="h-3.5 w-3.5" />
                  Invalid key. Please check and try again.
                </p>
              )}
              {keyStatus === 'valid' && (
                <p className="flex items-center gap-1.5 text-xs text-[#0A6B47]">
                  <KeyRound aria-hidden="true" className="h-3.5 w-3.5" />
                  Key saved!
                </p>
              )}
              <p className="text-xs text-[#5B6E87]">
                Your key stays in your browser and is never sent to our servers.
              </p>
            </form>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Messages area. aria-live announces new answers, including vault-grounded citations. */}
      <div ref={scrollRef} aria-live="polite" className="mt-3 flex-1 space-y-3 overflow-y-auto" style={{ maxHeight: '320px' }}>
        {isEmpty && (
          <div className="space-y-3 py-2">
            <p className="text-sm text-[#4E6784]">
              {hasKey
                ? 'Ask about your receipts, warranties, or anything else.'
                : 'Add your Gemini API key to start chatting, or ask about your vault below.'}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {STARTER_QUESTIONS.map((q) => (
                <Button
                  key={q}
                  type="button"
                  variant="quiet"
                  onClick={() => handleFollowUpClick(q)}
                  className="chip !px-2.5 !py-1 !text-xs"
                >
                  {q}
                </Button>
              ))}
            </div>
          </div>
        )}

        {messages.map((msg) => (
          <div key={msg.id} className={`rounded-xl px-3 py-2 ${msg.role === 'user' ? 'bg-[#3B74B4]/10 ml-6' : 'bg-white/60 mr-6'}`}>
            <p className="whitespace-pre-wrap text-sm leading-relaxed text-[#172B46]">{msg.text}</p>
            {msg.citations && msg.citations.length > 0 && (
              <div className="mt-2">
                <p className="text-xs font-medium uppercase tracking-wider text-[#5B6E87]">Cited receipts</p>
                <ul className="mt-1.5 space-y-1">
                  {msg.citations.map((citation) => (
                    <li key={citation.href}>
                      <Link
                        href={citation.href}
                        className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-[#334A66] transition-colors hover:bg-white/70 hover:text-[#0F1E33]"
                      >
                        <span className="font-semibold text-[#2F639D]">#{citation.receiptId}</span>
                        <span>{citation.merchant ?? 'Receipt'}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {msg.followUps && msg.followUps.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {msg.followUps.map((q) => (
                  <Button
                    key={q}
                    type="button"
                    variant="quiet"
                    onClick={() => handleFollowUpClick(q)}
                    className="chip !border-[#9BA4B2]/50 !bg-white/55 !px-2.5 !py-1 !text-xs hover:!border-[#3B74B4]/50"
                  >
                    {q}
                  </Button>
                ))}
              </div>
            )}
          </div>
        ))}

        {state.kind === 'loading' && (
          <div className="flex items-center gap-2 rounded-xl bg-white/60 px-3 py-2 text-sm text-[#5B6E87]">
            <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin text-[#2F639D]" />
            Thinking...
          </div>
        )}

        {state.kind === 'error' && state.message && (
          <div className="flex items-start gap-2 rounded-xl border border-[#C42B45]/30 bg-[#C42B45]/5 px-3 py-2 text-sm text-[#C42B45]">
            <TriangleAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
            {state.message}
          </div>
        )}
      </div>

      {/* Input form */}
      <form onSubmit={handleSubmit} className="mt-3 flex gap-2">
        <label htmlFor="chat-input" className="sr-only">
          Your message
        </label>
        <Input
          id="chat-input"
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Ask anything..."
          autoComplete="off"
          maxLength={1000}
          disabled={state.kind === 'loading'}
          className="!flex-1 !rounded-xl !py-2 !text-sm"
        />
        <Button
          type="submit"
          aria-label="Send question"
          variant="primary"
          disabled={state.kind === 'loading' || input.trim() === ''}
          className="!px-3"
        >
          {state.kind === 'loading' ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Send aria-hidden="true" className="h-4 w-4" />}
        </Button>
      </form>
    </Glass>
  );
}
