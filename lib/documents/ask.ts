// Answers questions about personal documents for POST /api/ask.
//
// Privacy rules, each enforced here and covered by a test:
//   1. A document question is answered only with a verified passphrase, sent in the
//      `X-Vault-Passphrase` header as base64 of its UTF-8 bytes. Without one the answer says the
//      vault is locked and does not say whether any document exists.
//   2. An answer states a document's type, its expiry date and the days left. It never contains an
//      ID number, a masked identifier, a title, a holder name or any decrypted field.
//   3. The answer is a fixed template. It never goes to a language model.
import { daysBetween, type DateOnly } from '@/lib/deadlines';
import { parseQuestion } from '@/lib/ask/parseQuestion';
import type { AskResponse, DocumentCitation } from '@/lib/ask/types';
import { checkVaultPassphrase, listForAnswers, type ExpiryRow } from './service';
import type { SqlStore } from './store';
import { DOC_TYPE_LABELS, type PersonalDocType } from './types';

export { PASSPHRASE_HEADER, encodePassphraseHeader, readPassphraseHeader } from './passphraseHeader';

interface DocumentIntent {
  /** Types named in the question. Empty with `all` set when it asks about documents in general. */
  types: PersonalDocType[];
  all: boolean;
  /** A word only a personal document uses (passport, Aadhaar...), as against "insurance". */
  strong: boolean;
}

const STRONG: ReadonlyArray<[RegExp, PersonalDocType]> = [
  [/\bpassports?\b/, 'passport'],
  [/\baadh?a+rs?\b/, 'aadhaar'],
  [/\bpan\s+(?:card|number|no)\b/, 'pan'],
  [/\b(?:driving|driver'?s?)\s+licen[cs]es?\b|\bdl\b/, 'driving_license'],
];
const WEAK: ReadonlyArray<[RegExp, PersonalDocType]> = [
  [/\binsurance\b/, 'insurance'],
  [/\bcertificates?\b/, 'certificate'],
];
const GENERAL = /\b(?:personal|identity|id)\s+(?:documents?|cards?|papers?)\b|\bmy\s+(?:documents?|ids?)\b/;
const ASKS = /\b(?:expir\w*|renew\w*|valid\w*|lapse\w*|due|run\s+out|do\s+i\s+have|have\s+i\s+got|which|what|list|show)\b/;
// A question that mentions a purchase is about a receipt, whatever else it says.
const RECEIPT_WORDS = /\b(?:receipts?|warrant\w*|returns?|refunds?|bought|purchase\w*|paid|spent|price|total)\b/;

/** Null when the question is not about personal documents. */
export function detectDocumentIntent(question: string): DocumentIntent | null {
  const q = question.toLowerCase();
  if (RECEIPT_WORDS.test(q) || !ASKS.test(q)) return null;
  const strong = STRONG.filter(([re]) => re.test(q)).map(([, t]) => t);
  const weak = WEAK.filter(([re]) => re.test(q)).map(([, t]) => t);
  const general = GENERAL.test(q);
  if (strong.length > 0) return { types: [...strong, ...weak], all: false, strong: true };
  if (general) return { types: [], all: true, strong: true };
  if (weak.length > 0) return { types: weak, all: false, strong: false };
  return null;
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

function describe(row: ExpiryRow, today: DateOnly): { text: string; days: number | null } {
  const label = `${DOC_TYPE_LABELS[row.doc_type]} #${row.id}`;
  const review = row.needs_review ? ' It needs review.' : '';
  if (row.expires_on === null) return { text: `${label} has no expiry date stored.${review}`, days: null };
  const days = daysBetween(today, row.expires_on);
  if (days === 0) return { text: `${label} expires today (${row.expires_on}).${review}`, days };
  if (days > 0) return { text: `${label} expires on ${row.expires_on}, in ${plural(days, 'day')}.${review}`, days };
  return { text: `${label} expired on ${row.expires_on}, ${plural(-days, 'day')} ago.${review}`, days };
}

function reply(question: string, today: DateOnly, answer: string, status: AskResponse['status'], documents: DocumentCitation[] = []): AskResponse {
  return {
    status,
    answer,
    citations: [],
    documents,
    // Receipt-oriented and unused for a document answer: the UI shows `documents` instead.
    filter: parseQuestion(question, today),
    phrasing: 'template',
  };
}

/**
 * The answer to a question about personal documents, or null when it is not one (the caller then
 * answers it from receipts as usual). `passphrase` is the decoded header value, or null.
 */
export async function answerDocumentQuestion(
  store: SqlStore,
  question: string,
  passphrase: string | null,
  today: DateOnly,
): Promise<AskResponse | null> {
  const intent = detectDocumentIntent(question);
  if (intent === null) return null;

  const check = passphrase === null ? 'invalid' : await checkVaultPassphrase(store, passphrase);
  if (check !== 'ok') {
    // "insurance" and "certificate" are also words on receipts, so without access they fall through.
    if (!intent.strong) return null;
    if (check === 'wrong') return reply(question, today, 'That passphrase did not unlock the Personal Vault.', 'not_found');
    if (check === 'empty') return reply(question, today, 'There are no personal documents in the Personal Vault.', 'not_found');
    return reply(question, today, 'The Personal Vault is locked. Unlock it with your passphrase to ask about personal documents.', 'not_found');
  }

  const all = await listForAnswers(store);
  const matches = intent.all ? all : all.filter((d) => intent.types.includes(d.doc_type));
  if (matches.length === 0) {
    if (!intent.strong) return null;
    const what = intent.types.map((t) => DOC_TYPE_LABELS[t]).join(' or ');
    return reply(question, today, `No ${what} is stored in the Personal Vault.`, 'not_found');
  }

  const shown = matches.slice(0, 10);
  const documents: DocumentCitation[] = [];
  const lines: string[] = [];
  for (const row of shown) {
    const { text, days } = describe(row, today);
    lines.push(text);
    documents.push({
      kind: 'document',
      document_id: row.id,
      doc_type: row.doc_type,
      label: DOC_TYPE_LABELS[row.doc_type],
      expires_on: row.expires_on,
      days_left: days,
      needs_review: row.needs_review,
    });
  }
  const more = matches.length > shown.length ? ` ${plural(matches.length - shown.length, 'more document')} not shown.` : '';
  const lead = matches.length === 1 ? '' : `You have ${plural(matches.length, 'matching document')}. `;
  return reply(question, today, `${lead}${lines.join(' ')}${more}`, 'answered', documents);
}
