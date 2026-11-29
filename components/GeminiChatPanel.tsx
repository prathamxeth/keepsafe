'use client';

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import Link from 'next/link';
import { Button, Glass, Input } from 'open-glass-ui';
import { LoaderCircle, MessageSquareText, Send, TriangleAlert } from 'lucide-react';
import { MAX_QUESTION_LENGTH } from '@/lib/ask/parseQuestion';
import { CHAT_HISTORY_LIMIT, CHAT_MAX_MESSAGE_CHARS, type ChatMessage, type ChatResponse, type ChatSource } from '@/lib/chat/contract';
import { vaultSession } from '@/lib/security/vaultSession';

/** A receipt an answer cites, linked to its page. */
interface ReceiptLink {
  receiptId: number;
  merchant: string | null;
  href: string;
}

interface Message {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  /** Assistant messages only: which engine wrote the text. */
  source?: ChatSource;
  citations?: ReceiptLink[];
}

interface ChatState {
  kind: 'idle' | 'loading' | 'error';
  message?: string;
}

/** Questions the vault can answer from its receipts, so each one works with or without Gemini. */
const STARTER_QUESTIONS = ['When does my warranty expire?', 'Which price went up?', 'Find receipts over $50'];

const SOURCE_NOTE: Readonly<Record<ChatSource, string>> = {
  gemini: 'Worded by Gemini. Every amount and date was checked against your receipts.',
  local: 'Answered from your vault.',
};

function generateId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function isChatResponse(value: unknown): value is ChatResponse {
  const v = value as ChatResponse | null;
  return (
    typeof v === 'object' &&
    v !== null &&
    (v.status === 'answered' || v.status === 'not_found') &&
    typeof v.answer === 'string' &&
    Array.isArray(v.citations) &&
    (v.source === 'gemini' || v.source === 'local')
  );
}

/** One link per cited receipt, in the order the answer cites them. */
function receiptLinks(response: ChatResponse): ReceiptLink[] {
  const links = new Map<number, ReceiptLink>();
  for (const citation of response.citations) {
    if (citation.kind !== 'receipt' || citation.receipt_id === null || links.has(citation.receipt_id)) continue;
    links.set(citation.receipt_id, { receiptId: citation.receipt_id, merchant: citation.merchant, href: `/receipts/${citation.receipt_id}` });
  }
  return [...links.values()];
}

type ChatResult = { ok: true; response: ChatResponse } | { ok: false; message: string };

/**
 * Sends the conversation to the server. The server holds any Gemini key and decides whether Gemini
 * or the vault writes the answer, so this panel never sees a key and never contacts Google.
 */
async function askChat(history: ChatMessage[]): Promise<ChatResult> {
  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: history }),
    });
    vaultSession.touch();
    const body: unknown = await res.json().catch(() => null);
    if (res.ok && isChatResponse(body)) return { ok: true, response: body };
    if ((body as { error?: string } | null)?.error === 'ungrounded_answer') {
      return { ok: false, message: 'The answer could not be checked against your receipts, so it is not shown.' };
    }
    if (res.status === 400) return { ok: false, message: `Ask a question of 1 to ${MAX_QUESTION_LENGTH} characters.` };
    return { ok: false, message: 'Something went wrong while answering.' };
  } catch {
    return { ok: false, message: 'Could not reach the vault. Is KeepSafe still running?' };
  }
}

/**
 * Chat about your receipts. Answers come from POST /api/chat: Gemini when the server has a key,
 * otherwise the vault's own grounded answer. Receipt citations are links either way.
 */
export function GeminiChatPanel() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [state, setState] = useState<ChatState>({ kind: 'idle' });

  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Scroll to bottom when messages change
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const trimmed = input.trim();
    if (trimmed === '' || state.kind === 'loading') return;

    const userMessage: Message = { id: generateId(), role: 'user', text: trimmed };
    // Only the latest turns, each cut to what the server accepts. A question that failed stays in the
    // list; the server joins two user messages in a row.
    const history: ChatMessage[] = [...messages, userMessage].slice(-CHAT_HISTORY_LIMIT).map((m) => ({
      role: m.role,
      content: m.text.slice(0, m.role === 'user' ? MAX_QUESTION_LENGTH : CHAT_MAX_MESSAGE_CHARS),
    }));
    setMessages((prev) => [...prev, userMessage]);
    setInput('');
    setState({ kind: 'loading' });

    const result = await askChat(history);
    if (!result.ok) {
      setState({ kind: 'error', message: result.message });
      return;
    }
    const { response } = result;
    setMessages((prev) => [...prev, { id: generateId(), role: 'assistant', text: response.answer, source: response.source, citations: receiptLinks(response) }]);
    setState({ kind: 'idle' });
  }

  function handleStarterClick(question: string): void {
    setInput(question);
    inputRef.current?.focus();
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

  const isEmpty = messages.length === 0;

  return (
    <Glass as="section" aria-labelledby="chat-title" className="panel flex flex-col p-5">
      <h2 id="chat-title" className="panel-title">
        <MessageSquareText aria-hidden="true" className="h-4 w-4 text-[#2F639D]" />
        Ask Gemini
      </h2>

      {/* Messages area. aria-live announces new answers, including vault-grounded citations. */}
      <div ref={scrollRef} aria-live="polite" className="mt-3 flex-1 space-y-3 overflow-y-auto" style={{ maxHeight: '320px' }}>
        {isEmpty && (
          <div className="space-y-3 py-2">
            <p className="text-sm text-[#4E6784]">Ask about your receipts, warranties, or return deadlines.</p>
            <div className="flex flex-wrap gap-1.5">
              {STARTER_QUESTIONS.map((q) => (
                <Button key={q} type="button" variant="quiet" onClick={() => handleStarterClick(q)} className="chip !px-2.5 !py-1 !text-xs">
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
            {msg.source !== undefined && <p className="mt-2 text-xs text-[#5B6E87]">{SOURCE_NOTE[msg.source]}</p>}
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
          maxLength={MAX_QUESTION_LENGTH}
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
