'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { Badge, Button, Glass, Input } from 'open-glass-ui';
import { motion } from 'motion/react';
import { LoaderCircle, MessageSquareText, Search, TriangleAlert } from 'lucide-react';
import type { ParsedFilter } from '@/lib/ask/parseQuestion';
import type { AskResponse, Citation, DocumentCitation } from '@/lib/ask/types';
import { encodePassphraseHeader } from '@/lib/documents/passphraseHeader';
import { vaultSession } from '@/lib/security/vaultSession';
import { formatDate } from './format';
import { INTENT_LABELS } from './labels';

const MAX_QUESTION_LENGTH = 500;

const MotionAnswer = motion.div as unknown as React.ComponentType<Record<string, unknown>>;

/** Questions the sample vault can answer, so the panel is useful on first launch. */
const EXAMPLES = [
  'When does my headphones warranty expire?',
  'Which price went up?',
  'Total spent in March 2024',
  'Find receipts over $50',
];

type State =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'answer'; response: AskResponse }
  | { kind: 'error'; message: string };

function isAskResponse(value: unknown): value is AskResponse {
  const v = value as AskResponse;
  return typeof v === 'object' && v !== null && (v.status === 'answered' || v.status === 'not_found') && typeof v.answer === 'string' && Array.isArray(v.citations);
}

/** Ask My Drawer: posts to /api/ask and shows the answer with the receipts it cites. */
export function AskBar() {
  const [question, setQuestion] = useState('');
  const [state, setState] = useState<State>({ kind: 'idle' });

  async function ask(text: string): Promise<void> {
    const trimmed = text.trim();
    if (trimmed === '' || state.kind === 'loading') return;
    setState({ kind: 'loading' });
    try {
      // While the Personal Vault is unlocked, its passphrase goes with the question so documents can
      // be answered. It is sent as a header, never in the body, and never stored by this component.
      const passphrase = vaultSession.getPassphrase();
      const res = await fetch('/api/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(passphrase === null ? {} : { 'X-Vault-Passphrase': encodePassphraseHeader(passphrase) }) },
        body: JSON.stringify({ question: trimmed }),
      });
      if (passphrase !== null) vaultSession.touch();
      const body: unknown = await res.json().catch(() => null);
      if (res.ok && isAskResponse(body)) setState({ kind: 'answer', response: body });
      else if ((body as { error?: string } | null)?.error === 'ungrounded_answer') {
        setState({ kind: 'error', message: 'The answer could not be checked against your receipts, so it is not shown.' });
      } else if (res.status === 400) setState({ kind: 'error', message: `Ask a question of 1 to ${MAX_QUESTION_LENGTH} characters.` });
      else setState({ kind: 'error', message: 'Something went wrong while answering.' });
    } catch {
      setState({ kind: 'error', message: 'Could not reach the vault. Is PaperTrail still running?' });
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    void ask(question);
  }

  // The browser shell's address bar forwards anything that is not a papertrail:// location here,
  // so a user can type a question straight into the command bar.
  useEffect(() => {
    const onCommand = (event: Event): void => {
      const detail = (event as CustomEvent<{ question?: unknown }>).detail;
      if (typeof detail?.question !== 'string') return;
      setQuestion(detail.question);
      void ask(detail.question);
    };
    window.addEventListener('papertrail:ask', onCommand);
    return () => window.removeEventListener('papertrail:ask', onCommand);
  });

  const loading = state.kind === 'loading';

  return (
    <Glass as="section" aria-labelledby="ask-title" className="panel p-5">
      <h2 id="ask-title" className="panel-title">
        <MessageSquareText aria-hidden="true" className="h-4 w-4 text-[#2F639D]" />
        Ask My Drawer
      </h2>
      <p className="mt-1 text-xs text-[#4E6784]">
        Answers come only from your stored receipts, and every amount is cited. Unlock the Personal Vault to ask when a passport or policy expires.
      </p>

      <form onSubmit={onSubmit} className="mt-4 flex gap-2">
        <label htmlFor="ask-question" className="sr-only">
          Your question
        </label>
        <div className="relative min-w-0 flex-1">
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#5B6E87]" />
          <Input
            id="ask-question"
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            maxLength={MAX_QUESTION_LENGTH}
            placeholder="When does my headphones warranty expire?"
            autoComplete="off"
            className="!w-full !rounded-xl !py-2 !pl-9 !pr-3 !text-sm placeholder:!text-[#5B6E87]"
          />
        </div>
        <Button type="submit" disabled={loading || question.trim() === ''} variant="primary">
          {loading && <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" />}
          Ask
        </Button>
      </form>

      <div className="mt-3 flex flex-wrap gap-1.5">
        {EXAMPLES.map((example) => (
          <Button
            key={example}
            type="button"
            disabled={loading}
            onClick={() => {
              setQuestion(example);
              void ask(example);
            }}
            variant="quiet"
            aria-pressed={question === example}
            className={`chip !px-2.5 !py-1 !text-xs transition-all duration-200 ${
              question === example ? '!border-[#3B74B4]/60 !bg-[#3B74B4]/12 !text-[#255387]' : '!text-[#334A66] hover:!border-[#6B9AD0]/70'
            }`}
          >
            {example}
          </Button>
        ))}
      </div>

      <div aria-live="polite" className="mt-4">
        {state.kind === 'error' && (
          <p className="flex items-center gap-2 text-sm text-[#C42B45]">
            <TriangleAlert aria-hidden="true" className="h-4 w-4" />
            {state.message}
          </p>
        )}
        {state.kind === 'answer' && <Answer response={state.response} />}
      </div>
    </Glass>
  );
}

function Answer({ response }: { response: AskResponse }) {
  const documents = response.documents ?? [];
  const receipts = response.citations.filter((c) => c.kind === 'receipt');
  const aggregates = response.citations.filter((c) => c.kind === 'aggregate');
  return (
    <MotionAnswer
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ type: 'spring', stiffness: 340, damping: 30 }}
      className="space-y-3 rounded-xl border border-[#9BA4B2]/55 bg-white/60 p-4"
    >
      <p className={`whitespace-pre-line text-sm leading-relaxed ${response.status === 'not_found' ? 'text-[#4E6784]' : 'text-[#172B46]'}`}>
        {response.answer}
      </p>
      {documents.length === 0 && <ReadAs filter={response.filter} />}
      {documents.length > 0 && (
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-[#5B6E87]">Personal documents</p>
          <ul className="mt-2 space-y-1.5">
            {documents.map((d) => (
              <li key={d.document_id}>
                <DocumentLine doc={d} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {aggregates.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {aggregates.map((a) => (
            <li key={a.currency ?? 'none'}>
              <Badge tone="positive" className="chip !border-[#0E8A5B]/35 !bg-[#0E8A5B]/10 !text-[#0A6B47]">
                Total {a.amount_display} · {a.receipt_ids?.length ?? 0} {a.receipt_ids?.length === 1 ? 'receipt' : 'receipts'}
              </Badge>
            </li>
          ))}
        </ul>
      )}
      {receipts.length > 0 && (
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-[#5B6E87]">Cited receipts</p>
          <ul className="mt-2 space-y-1.5">
            {receipts.map((c) => (
              <li key={`${c.receipt_id}-${c.field}`}>
                <CitationLink citation={c} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {response.phrasing === 'llm' && (
        <p className="text-xs text-[#5B6E87]">Reworded by the language model and checked against the citations.</p>
      )}
    </MotionAnswer>
  );
}

function DocumentLine({ doc: d }: { doc: DocumentCitation }) {
  const expired = d.days_left !== null && d.days_left < 0;
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg px-2 py-1.5 text-xs text-[#334A66]">
      <span className="font-semibold text-[#2F639D]">#{d.document_id}</span>
      <span className="text-[#172B46]">{d.label}</span>
      <span className="text-[#4E6784]">{d.expires_on === null ? 'no expiry date' : `${expired ? 'expired' : 'expires'} ${formatDate(d.expires_on)}`}</span>
      {d.needs_review && <span className="chip border-[#B86B00]/40 text-[#8F5400]">needs review</span>}
    </span>
  );
}

function CitationLink({ citation: c }: { citation: Citation }) {
  const when =
    c.field === 'warranty_expires_on'
      ? `warranty ${c.date ? formatDate(c.date) : ''}`
      : c.field === 'return_deadline'
        ? `return by ${c.date ? formatDate(c.date) : ''}`
        : c.purchase_date
          ? formatDate(c.purchase_date)
          : null;
  return (
    <Link
      href={`/receipts/${c.receipt_id}`}
      className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg px-2 py-1.5 text-xs text-[#334A66] transition-colors hover:bg-white/70 hover:text-[#0F1E33]"
    >
      <span className="font-semibold text-[#2F639D]">#{c.receipt_id}</span>
      <span className="text-[#172B46]">{c.merchant ?? 'Unknown merchant'}</span>
      {c.amount_display !== null && <span className="tabular-nums">{c.amount_display}</span>}
      {c.delta_display != null && <span className="text-[#C42B45]">+{c.delta_display}</span>}
      {when !== null && <span className="text-[#4E6784]">{when}</span>}
      {c.is_estimated && <span className="chip border-[#B86B00]/40 text-[#8F5400]">estimated</span>}
      {c.needs_review && <span className="chip border-[#B86B00]/40 text-[#8F5400]">needs review</span>}
    </Link>
  );
}

/** How the question was read, so a surprising answer can be traced to its filter. */
function ReadAs({ filter }: { filter: ParsedFilter }) {
  const parts: string[] = [INTENT_LABELS[filter.intent]];
  if (filter.dateRange) {
    parts.push(
      filter.dateRange.from === filter.dateRange.to
        ? formatDate(filter.dateRange.from)
        : `${formatDate(filter.dateRange.from)} – ${formatDate(filter.dateRange.to)}`,
    );
  }
  if (filter.amount.min) parts.push(`${filter.amount.min.inclusive ? 'at least' : 'over'} ${filter.amount.min.raw}`);
  if (filter.amount.max) parts.push(`${filter.amount.max.inclusive ? 'at most' : 'under'} ${filter.amount.max.raw}`);
  for (const k of filter.keywords) parts.push(`“${k.word}”`);
  return (
    <p className="flex flex-wrap items-center gap-1.5 text-xs text-[#5B6E87]">
      Read as
      {parts.map((p) => (
        <span key={p} className="chip border-[#9BA4B2]/60 bg-white/55 text-[#334A66]">
          {p}
        </span>
      ))}
    </p>
  );
}
