// Stages 3 to 7 of Ask My Drawer: citations from stored rows, a deterministic template answer,
// optional LLM rewording, and verification. Nothing here estimates, rounds, or invents: every
// number, date, merchant and id in an answer comes from a citation, and verifyAnswer() checks it.
import type { Database } from 'better-sqlite3';
import type { DateOnly } from '../deadlines';
import { formatMoneyCode } from '../extraction/money';
import { isUnconstrained, parseQuestion, type ParsedFilter } from './parseQuestion';
import { retrieveReceipts, type RetrievedReceipt, type Retrieval } from './retrieve';
import type { AskResponse, Citation, CitationField, Phraser } from './types';
import { verifyAnswer } from './verify';

export const NOT_FOUND_ANSWER = "I couldn't find a matching receipt in your vault.";
export const LLM_TIMEOUT_MS = 3000;
const MAX_LLM_ANSWER_LENGTH = 2000;

/** A template answer that failed verification is a bug, and is never sent. */
export class UngroundedAnswerError extends Error {
  constructor(public readonly problems: string[]) {
    super(`template answer failed verification: ${problems.join('; ')}`);
    this.name = 'UngroundedAnswerError';
  }
}

export interface AnswerOptions {
  /** Rewords the template answer. Used only when ASK_LLM_PROVIDER is set. */
  phraser?: Phraser;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
}

// ---------------------------------------------------------------------------
// Citations
// ---------------------------------------------------------------------------
function display(minor: number | null, currency: string | null, exponent: number | null): string | null {
  return minor !== null && currency !== null && exponent !== null ? formatMoneyCode(minor, currency, exponent) : null;
}

const FIELD_FOR: Readonly<Record<ParsedFilter['intent'], CitationField>> = {
  warranty_expiry: 'warranty_expires_on',
  return_deadline: 'return_deadline',
  price_hike: 'price_hike',
  total_spent: 'total',
  find: 'total',
};

function receiptCitation(r: RetrievedReceipt, intent: ParsedFilter['intent']): Citation {
  const field = FIELD_FOR[intent];
  const date = field === 'warranty_expires_on' ? r.warranty_expires_on : field === 'return_deadline' ? r.return_deadline : r.purchase_date;
  const estimated = field === 'warranty_expires_on' ? r.warranty_is_estimated : field === 'return_deadline' ? r.return_window_is_estimated : false;
  const c: Citation = {
    kind: 'receipt',
    receipt_id: r.id,
    field,
    amount_minor: r.total_minor,
    currency: r.currency,
    amount_display: display(r.total_minor, r.currency, r.minor_unit_exponent),
    date,
    purchase_date: r.purchase_date,
    merchant: r.merchant,
    item: r.first_item,
    is_estimated: estimated,
    needs_review: r.needs_review,
  };
  if (field === 'price_hike') {
    c.delta_minor = r.price_hike_delta_minor;
    c.delta_display = display(r.price_hike_delta_minor, r.currency, r.minor_unit_exponent);
  }
  return c;
}

/** One aggregate per currency, summing exactly the receipts cited for it. */
function aggregateCitations(receipts: Citation[], rows: RetrievedReceipt[]): Citation[] {
  const exponent = new Map<string, number>();
  for (const r of rows) if (r.currency !== null && r.minor_unit_exponent !== null) exponent.set(r.currency, r.minor_unit_exponent);
  const byCurrency = new Map<string, Citation[]>();
  for (const c of receipts) {
    if (c.currency === null || c.amount_minor === null) continue;
    byCurrency.set(c.currency, [...(byCurrency.get(c.currency) ?? []), c]);
  }
  const out: Citation[] = [];
  for (const [currency, members] of byCurrency) {
    let sum = BigInt(0);
    for (const m of members) sum += BigInt(m.amount_minor as number);
    if (sum > BigInt(Number.MAX_SAFE_INTEGER) || sum < BigInt(-Number.MAX_SAFE_INTEGER)) {
      throw new RangeError(`the total for ${currency} is too large to state exactly`);
    }
    const minor = Number(sum);
    out.push({
      kind: 'aggregate',
      receipt_id: null,
      receipt_ids: members.map((m) => m.receipt_id as number),
      field: 'total',
      amount_minor: minor,
      currency,
      amount_display: display(minor, currency, exponent.get(currency) ?? null),
      date: null,
      purchase_date: null,
      merchant: null,
      item: null,
      is_estimated: false,
      needs_review: false,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Template answer
// ---------------------------------------------------------------------------
function label(c: Citation): string {
  if (c.item && c.merchant) return `${c.item} (${c.merchant})`;
  return c.item ?? c.merchant ?? `receipt #${c.receipt_id}`;
}

/** "(receipt #1, USD 349.99, bought 2024-03-14)". Parts that are not known are left out. */
function details(c: Citation, withId: boolean): string {
  const parts = [
    withId ? `receipt #${c.receipt_id}` : null,
    c.amount_display,
    c.purchase_date ? `bought ${c.purchase_date}` : null,
  ].filter((p): p is string => p !== null);
  return parts.length === 0 ? '' : ` (${parts.join(', ')})`;
}

const ESTIMATE_NOTE: Readonly<Record<string, string>> = {
  warranty_expires_on: 'This date is estimated: the receipt does not print a warranty term, so the standard warranty period is assumed.',
  return_deadline: 'This date is estimated: the receipt does not print a return window, so the standard return period is assumed.',
};

function composeDeadline(cites: Citation[], retrieval: Retrieval): string {
  const isWarranty = cites[0].field === 'warranty_expires_on';
  const sentences: string[] = [];
  if (cites.length === 1) {
    const c = cites[0];
    sentences.push(
      isWarranty
        ? `Your warranty for ${label(c)} expires on ${c.date}${details(c, true)}.`
        : `Your return window for ${label(c)} ends on ${c.date}${details(c, true)}.`,
    );
  } else {
    sentences.push(`I found ${cites.length} receipts with ${isWarranty ? 'a warranty' : 'a return window'}.`);
    for (const c of cites) {
      sentences.push(
        `#${c.receipt_id} ${label(c)}: ${isWarranty ? 'warranty expires' : 'return window ends'} ${c.date}${c.is_estimated ? ' (estimated)' : ''}${details(c, false)}.`,
      );
    }
  }
  if (cites.some((c) => c.is_estimated)) sentences.push(ESTIMATE_NOTE[cites[0].field]);
  for (const c of cites.filter((x) => x.needs_review)) sentences.push(`Receipt #${c.receipt_id} needs review, so its details may be incomplete.`);
  if (retrieval.truncated) sentences.push('Showing only the most recent matches.');
  return sentences.join(cites.length > 1 ? '\n' : ' ');
}

function composePriceHike(cites: Citation[], retrieval: Retrieval): string {
  const sentences: string[] = [];
  const rose = (c: Citation): string => (c.delta_display ? `rose by ${c.delta_display}` : 'rose');
  if (cites.length === 1) {
    const c = cites[0];
    sentences.push(`The price of ${label(c)} ${rose(c)}${c.date ? ` on ${c.date}` : ''} (receipt #${c.receipt_id}${c.amount_display ? `, now ${c.amount_display}` : ''}).`);
  } else {
    sentences.push(`I found ${cites.length} price increases.`);
    for (const c of cites) {
      sentences.push(`#${c.receipt_id} ${label(c)}: ${rose(c)}${c.date ? ` on ${c.date}` : ''}${c.amount_display ? ` (now ${c.amount_display})` : ''}.`);
    }
  }
  for (const c of cites.filter((x) => x.needs_review)) sentences.push(`Receipt #${c.receipt_id} needs review, so its details may be incomplete.`);
  if (retrieval.truncated) sentences.push('Showing only the most recent matches.');
  return sentences.join(cites.length > 1 ? '\n' : ' ');
}

function composeTotal(receipts: Citation[], aggregates: Citation[], retrieval: Retrieval): string {
  const parts = aggregates.map((a) => {
    const n = a.receipt_ids?.length ?? 0;
    return `${a.amount_display ?? `${a.amount_minor} ${a.currency ?? ''}`} across ${n} ${n === 1 ? 'receipt' : 'receipts'}`;
  });
  const sentences = [`You spent ${parts.join(' and ')}.`];
  if (retrieval.truncated) sentences.push('Some older matching receipts are not included.');
  if (retrieval.excludedForReview > 0) sentences.push('Receipts that need review are not counted.');
  void receipts;
  return sentences.join(' ');
}

function composeFind(cites: Citation[], retrieval: Retrieval): string {
  const sentences: string[] = [];
  if (cites.length === 1) {
    const c = cites[0];
    sentences.push(`I found receipt #${c.receipt_id}: ${label(c)}${details(c, false) === '' ? '' : `${details(c, false).replace(/^ \(/, ', ').replace(/\)$/, '')}`}.`);
  } else {
    sentences.push(`I found ${cites.length} matching receipts.`);
    for (const c of cites) sentences.push(`#${c.receipt_id} ${label(c)}${details(c, false)}${c.needs_review ? ' (needs review)' : ''}.`);
  }
  if (cites.length === 1 && cites[0].needs_review) sentences.push(`Receipt #${cites[0].receipt_id} needs review, so its details may be incomplete.`);
  if (retrieval.truncated) sentences.push('Showing only the most recent matches.');
  return sentences.join(cites.length > 1 ? '\n' : ' ');
}

// ---------------------------------------------------------------------------
// Optional LLM rewording
// ---------------------------------------------------------------------------
async function rephrase(
  phraser: Phraser,
  question: string,
  answer: string,
  citations: Citation[],
  timeoutMs: number,
): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('phraser timed out')), timeoutMs);
    });
    const out = await Promise.race([phraser({ question, answer, citations: structuredClone(citations) }), timeout]);
    if (typeof out !== 'string') return null;
    const text = out.trim();
    return text === '' || text.length > MAX_LLM_ANSWER_LENGTH ? null : text;
  } catch {
    return null; // any failure uses the template
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Public
// ---------------------------------------------------------------------------
/**
 * Answers a question from the stored receipts only. `today` ('YYYY-MM-DD', UTC) is passed in.
 * Reads the database and never writes to it. Throws UngroundedAnswerError if the template
 * answer fails verification (a bug), and RangeError for an invalid `today`.
 */
export type RetrievalProvider = (filter: ParsedFilter) => Retrieval | Promise<Retrieval>;

/** Shared answer/citation/verifier pipeline for local SQLite and async D1 retrieval. */
export async function answerQuestionFromRetriever(
  question: string,
  today: DateOnly,
  retrieve: RetrievalProvider,
  options: AnswerOptions = {},
): Promise<AskResponse> {
  const filter = parseQuestion(question, today);
  const notFound: AskResponse = { status: 'not_found', answer: NOT_FOUND_ANSWER, citations: [], filter, phrasing: 'template' };
  if (isUnconstrained(filter)) return notFound;

  const retrieval = await retrieve(filter);
  if (retrieval.rows.length === 0) return notFound;

  const receiptCites = retrieval.rows.map((r) => receiptCitation(r, filter.intent));
  let citations: Citation[] = receiptCites;
  let template: string;
  switch (filter.intent) {
    case 'warranty_expiry':
    case 'return_deadline':
      template = composeDeadline(receiptCites, retrieval);
      break;
    case 'price_hike':
      template = composePriceHike(receiptCites, retrieval);
      break;
    case 'total_spent': {
      const aggregates = aggregateCitations(receiptCites, retrieval.rows);
      if (aggregates.length === 0) return notFound;
      const summed = new Set(aggregates.flatMap((a) => a.receipt_ids ?? []));
      citations = [...aggregates, ...receiptCites.filter((c) => summed.has(c.receipt_id as number))];
      template = composeTotal(receiptCites, aggregates, retrieval);
      break;
    }
    default:
      template = composeFind(receiptCites, retrieval);
  }

  const checked = verifyAnswer(template, citations);
  if (!checked.ok) throw new UngroundedAnswerError(checked.problems);
  const env = options.env ?? process.env;
  if (options.phraser && (env.ASK_LLM_PROVIDER ?? '') !== '') {
    const reworded = await rephrase(options.phraser, question, template, citations, options.timeoutMs ?? LLM_TIMEOUT_MS);
    if (reworded !== null && verifyAnswer(reworded, citations).ok) return { status: 'answered', answer: reworded, citations, filter, phrasing: 'llm' };
  }
  return { status: 'answered', answer: template, citations, filter, phrasing: 'template' };
}

/**
 * Answers a question from local SQLite. Cloudflare calls answerQuestionFromRetriever with its D1
 * provider; keeping this wrapper preserves the old public API and all local tests.
 */
export async function answerQuestion(db: Database, question: string, today: DateOnly, options: AnswerOptions = {}): Promise<AskResponse> {
  return answerQuestionFromRetriever(question, today, (filter) => retrieveReceipts(db, filter), options);
}
