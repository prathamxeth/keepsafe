'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import Link from 'next/link';
import { Button, Glass, Badge, Input } from 'open-glass-ui';
import { Copy, Download, Eye, KeyRound, LoaderCircle, MessageSquareText, Send, TriangleAlert } from 'lucide-react';
import { MAX_QUESTION_LENGTH } from '@/lib/ask/parseQuestion';
import { CHAT_HISTORY_LIMIT, CHAT_MAX_MESSAGE_CHARS, type ChatMessage, type ChatResponse, type ChatSource } from '@/lib/chat/contract';
import { vaultSession } from '@/lib/security/vaultSession';
import { apiFetch } from '@/lib/client/apiFetch';
import { loadChatDraft, saveChatDraft, clearChatDraft } from '@/lib/client/chatDraft';
import { listVaultDocuments, type ListedDocument, downloadVaultDocument, revealVaultDocument } from './vaultDocuments';
import { matchDocumentQuery, extractFetchIntent } from '@/lib/documents/quickFetch';
import { displayDocumentTitle, displayMaskedIdentifier } from './PersonalVault';
import { DOC_TYPE_LABELS } from '@/lib/documents/types';
import { VaultUnlockModal } from './VaultUnlockModal';
import { useVaultUnlocked } from './useVaultSession';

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
  /** Present when Gemini had to use a named fallback model. */
  model?: string;
  citations?: ReceiptLink[];
  /** Document fetch result attached to this message. */
  documentCard?: DocumentCardData | 'unlock_required';
}

interface DocumentCardData {
  document: ListedDocument;
  identifier: string | null;
  error?: string;
}

interface ChatState {
  kind: 'idle' | 'loading' | 'error';
  message?: string;
}

/** Questions the vault can answer from its receipts, so each one works with or without Gemini. */
const STARTER_QUESTIONS = ['When does my warranty expire?', 'Which price went up?', 'Find receipts over $50'];
const GEMINI_FALLBACK_MODEL = 'gemini-3.8-flash';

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
    (v.source === 'gemini' || v.source === 'local') &&
    (v.model === undefined || typeof v.model === 'string')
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
    // The former direct fetch('/api/chat') call is intentionally routed through apiFetch so 401s can
    // lock the vault and show re-authentication without dropping the draft.
    const res = await apiFetch('/api/chat', {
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
  } catch (err) {
    // Handle structured ApiError from apiFetch wrapper
    if (err && typeof err === 'object' && 'code' in err) {
      const apiErr = err as { code: string; message: string; retryable: boolean };
      if (apiErr.code === 'network_error') {
        return { ok: false, message: 'Could not reach the vault. Check your internet connection.' };
      }
      if (apiErr.code === 'rate_limited') {
        return { ok: false, message: 'Too many requests. Please wait a moment and try again.' };
      }
      if (apiErr.code === 'server_error') {
        return { ok: false, message: 'The server is temporarily unavailable. Please try again.' };
      }
      // For session_expired, the VaultSessionProvider shows the re-auth prompt
      return { ok: false, message: apiErr.message };
    }
    return { ok: false, message: 'Could not reach the vault. Is KeepSafe still running?' };
  }
}

/**
 * Chat about your receipts. Answers come from POST /api/chat: Gemini when the server has a key,
 * otherwise the vault's own grounded answer. Receipt citations are links either way.
 *
 * Also supports inline document fetch: "fetch my pan card", "show my aadhaar", etc.
 */
export function GeminiChatPanel() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [state, setState] = useState<ChatState>({ kind: 'idle' });
  const [showUnlockModal, setShowUnlockModal] = useState(false);
  const [pendingFetchQuery, setPendingFetchQuery] = useState<string | null>(null);

  const isUnlocked = useVaultUnlocked();
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const draftReady = useRef(false);

  // Keep an unsent question across a session re-authentication redirect. The draft never leaves
  // this browser tab and is removed as soon as it is submitted.
  useEffect(() => {
    const draft = loadChatDraft();
    if (draft !== '') setInput(draft);
    draftReady.current = true;
  }, []);

  useEffect(() => {
    if (!draftReady.current) return;
    saveChatDraft(input);
  }, [input]);

  useEffect(() => {
    const focusChat = (): void => inputRef.current?.focus();
    window.addEventListener('papertrail:focus-chat', focusChat);
    return () => window.removeEventListener('papertrail:focus-chat', focusChat);
  }, []);

  // Scroll to bottom when messages change
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  // After unlock, if there's a pending fetch, execute it
  useEffect(() => {
    if (isUnlocked && pendingFetchQuery !== null) {
      void executeFetch(pendingFetchQuery);
      setPendingFetchQuery(null);
    }
  }, [isUnlocked, pendingFetchQuery]);

  const executeFetch = useCallback(async (query: string): Promise<void> => {
    if (!vaultSession.isUnlocked()) {
      setPendingFetchQuery(query);
      setShowUnlockModal(true);
      return;
    }

    try {
      const { documents } = await listVaultDocuments();
      const matched = matchDocumentQuery(query, documents);

      if (matched === null) {
        setMessages((prev) => [
          ...prev,
          {
            id: generateId(),
            role: 'assistant',
            text: `I couldn't find a document matching "${query}". Try "pan", "aadhaar", "passport", or a document title.`,
          },
        ]);
        return;
      }

      // Reveal the identifier
      let identifier: string | null = null;
      let error: string | undefined;
      try {
        const details = await revealVaultDocument(matched, {
          passphrase: vaultSession.getPassphrase(),
          dek: vaultSession.getDek(),
        });
        identifier = details.identifier;
        vaultSession.touch();
      } catch {
        error = 'Could not decrypt document details.';
      }

      setMessages((prev) => [
        ...prev,
        {
          id: generateId(),
          role: 'assistant',
          text: `Here's your ${DOC_TYPE_LABELS[matched.doc_type]}:`,
          documentCard: { document: matched, identifier, error },
        },
      ]);
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: generateId(),
          role: 'assistant',
          text: 'Could not load documents from the vault.',
        },
      ]);
    }
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const trimmed = input.trim();
    if (trimmed === '' || state.kind === 'loading') return;

    // Check if this is a document fetch intent
    const fetchIntent = extractFetchIntent(trimmed);
    if (fetchIntent !== null) {
      const userMessage: Message = { id: generateId(), role: 'user', text: trimmed };
      setMessages((prev) => [...prev, userMessage]);
      setInput('');

      if (!vaultSession.isUnlocked()) {
        // Show unlock prompt inline
        setMessages((prev) => [
          ...prev,
          {
            id: generateId(),
            role: 'assistant',
            text: 'Your vault is locked. Unlock it to fetch this document.',
            documentCard: 'unlock_required',
          },
        ]);
        setPendingFetchQuery(fetchIntent);
      } else {
        await executeFetch(fetchIntent);
      }
      return;
    }

    const userMessage: Message = { id: generateId(), role: 'user', text: trimmed };
    // Only the latest turns, each cut to what the server accepts. A question that failed stays in the
    // list; the server joins two user messages in a row.
    const history: ChatMessage[] = [...messages, userMessage].slice(-CHAT_HISTORY_LIMIT).map((m) => ({
      role: m.role,
      content: m.text.slice(0, m.role === 'user' ? MAX_QUESTION_LENGTH : CHAT_MAX_MESSAGE_CHARS),
    }));
    setMessages((prev) => [...prev, userMessage]);
    setInput('');
    clearChatDraft();
    setState({ kind: 'loading' });

    const result = await askChat(history);
    if (!result.ok) {
      setState({ kind: 'error', message: result.message });
      return;
    }
    const { response } = result;
    setMessages((prev) => [...prev, { id: generateId(), role: 'assistant', text: response.answer, source: response.source, model: response.model, citations: receiptLinks(response) }]);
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
    <>
      <Glass as="section" aria-labelledby="chat-title" className="panel flex flex-col p-5">
        <h2 id="chat-title" className="panel-title">
          <MessageSquareText aria-hidden="true" className="h-4 w-4 text-[#2F639D]" />
          Ask Gemini
        </h2>

        {/* Messages area. aria-live announces new answers, including vault-grounded citations. */}
        <div ref={scrollRef} aria-live="polite" className="mt-3 flex-1 space-y-3 overflow-y-auto" style={{ maxHeight: '320px' }}>
          {isEmpty && (
            <div className="space-y-3 py-2">
              <p className="text-sm text-[#4E6784]">Ask about your receipts, warranties, or return deadlines. Try "fetch my pan card" or "show my aadhaar".</p>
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

              {msg.documentCard === 'unlock_required' && (
                <div className="mt-3 rounded-lg border border-[#2F639D]/30 bg-[#2F639D]/5 p-3">
                  <Button
                    type="button"
                    variant="primary"
                    onClick={() => setShowUnlockModal(true)}
                    className="!text-sm"
                  >
                    <KeyRound aria-hidden="true" className="h-4 w-4" />
                    Unlock Vault to Fetch
                  </Button>
                </div>
              )}

              {msg.documentCard !== undefined && msg.documentCard !== 'unlock_required' && (
                <DocumentCard data={msg.documentCard} />
              )}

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
              {msg.source !== undefined && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Badge
                    tone={msg.source === 'local' ? 'warning' : 'positive'}
                    className={`chip !text-[10px] ${msg.source === 'local' ? '!border-[#B86B00]/35 !bg-[#B86B00]/10 !text-[#8F5400]' : '!border-[#0E8A5B]/35 !bg-[#0E8A5B]/10 !text-[#0A6B47]'}`}
                  >
                    {msg.source === 'local' ? 'Offline vault mode' : msg.model === GEMINI_FALLBACK_MODEL ? `Fallback · ${GEMINI_FALLBACK_MODEL}` : 'Gemini'}
                  </Badge>
                  <p className="text-xs text-[#5B6E87]">{SOURCE_NOTE[msg.source]}</p>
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
            placeholder="Ask anything or fetch a document..."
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
      {showUnlockModal && <VaultUnlockModal onClose={() => setShowUnlockModal(false)} />}
    </>
  );
}

/** Inline document card showing decrypted document details with Copy Number, View File, and Download actions. */
function DocumentCard({ data }: { data: DocumentCardData }) {
  const { document: doc, identifier, error } = data;
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  async function copyNumber(): Promise<void> {
    if (identifier === null) return;
    try {
      await navigator.clipboard.writeText(identifier);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      vaultSession.touch();
    } catch {
      // Silent fail
    }
  }

  async function downloadFile(): Promise<void> {
    setBusy(true);
    try {
      const file = await downloadVaultDocument(doc, {
        passphrase: vaultSession.getPassphrase(),
        dek: vaultSession.getDek(),
      });

      const url = URL.createObjectURL(new Blob([file.bytes as unknown as BlobPart], { type: file.mime }));
      const a = document.createElement('a');
      a.href = url;
      a.download = file.fileName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      vaultSession.touch();
    } catch {
      // Silent fail
    } finally {
      setBusy(false);
    }
  }

  const title = displayDocumentTitle(doc.title);
  const masked = displayMaskedIdentifier(doc.identifier_masked);

  return (
    <div className="mt-3 space-y-2 rounded-lg border border-[#9BA4B2]/55 bg-white/60 p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-semibold text-[#0F1E33]">{title}</p>
          <p className="text-xs text-[#5B6E87]">{DOC_TYPE_LABELS[doc.doc_type]}</p>
        </div>
      </div>

      {error !== undefined ? (
        <p className="text-xs text-[#C42B45]">{error}</p>
      ) : (
        <>
          {identifier !== null && (
            <div className="space-y-1">
              <p className="text-xs font-medium uppercase tracking-wider text-[#5B6E87]">ID Number</p>
              <div className="flex items-center gap-2">
                <code className="flex-1 rounded bg-[#0F1E33]/5 px-2 py-1 font-mono text-sm tabular-nums text-[#172B46]">
                  {identifier}
                </code>
              </div>
            </div>
          )}

          {doc.expires_on !== null && (
            <div className="space-y-1">
              <p className="text-xs font-medium uppercase tracking-wider text-[#5B6E87]">Expires</p>
              <p className="text-sm text-[#172B46]">{new Date(doc.expires_on).toLocaleDateString()}</p>
            </div>
          )}
        </>
      )}

      <div className="flex flex-wrap gap-2 pt-1">
        {identifier !== null && (
          <Button
            type="button"
            variant="quiet"
            onClick={() => void copyNumber()}
            disabled={busy}
            className="!text-xs"
          >
            <Copy aria-hidden="true" className="h-3.5 w-3.5" />
            {copied ? 'Copied!' : 'Copy Number'}
          </Button>
        )}
        <Button
          type="button"
          variant="quiet"
          onClick={() => void downloadFile()}
          disabled={busy}
          className="!text-xs"
        >
          {busy ? (
            <LoaderCircle aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Download aria-hidden="true" className="h-3.5 w-3.5" />
          )}
          Download
        </Button>
      </div>
    </div>
  );
}
