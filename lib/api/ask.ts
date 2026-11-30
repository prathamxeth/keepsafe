// Logic of POST /api/ask. It lives here because a Next.js route file may only export POST,
// runtime and similar config names. `db`, `today`, `phraser` and `env` are injectable for tests.
import type { Database } from 'better-sqlite3';
import { z } from 'zod';
import { UngroundedAnswerError, answerQuestion, answerQuestionFromRetriever } from '../ask/answer';
import { cloudRetrieveReceipts } from '../db/cloudQueries';
import { ensureCloudDatabase } from '../cloud/bootstrap';
import { isCloudflareRuntime } from '../db/driver';
import { MAX_QUESTION_LENGTH } from '../ask/parseQuestion';
import type { AskResponse, Phraser } from '../ask/types';
import { answerDocumentQuestion, detectDocumentIntent } from '../documents/ask';
import { localStore, openDocumentStore, type SqlStore } from '../documents/store';
import { rejectPassphraseHeader } from './passphraseGuard';

// A strict object: any other key is a bad request. The question is trimmed before its length is
// checked, so a string of spaces is empty.
export const AskRequestSchema = z.strictObject({
  question: z.string().trim().min(1).max(MAX_QUESTION_LENGTH),
});

export interface AskDeps {
  db?: Database;
  /** Today in UTC as 'YYYY-MM-DD'. Defaults to the system clock. */
  today?: () => string;
  phraser?: Phraser;
  env?: Record<string, string | undefined>;
  /** Where personal documents are read from. Defaults to `db`, or the runtime's own database. */
  store?: SqlStore;
}

const json = (body: unknown, status: number): Response => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/**
 * The vault's own answer to a question, on whichever runtime this is: personal-document metadata
 * first, otherwise stored receipts. Shared by POST /api/ask and POST /api/chat. Throws
 * UngroundedAnswerError when the template answer fails verification (a bug, never sent).
 */
export async function answerFromVault(question: string, deps: AskDeps = {}): Promise<AskResponse> {
  const today = (deps.today ?? (() => new Date().toISOString().slice(0, 10)))();
  // Questions about personal documents are answered by their own path, from a fixed template and public
  // metadata only. Anything else is a receipt question, as before.
  if (detectDocumentIntent(question) !== null) {
    const documentAnswer = await answerDocumentQuestion(deps.store ?? (deps.db ? localStore(deps.db) : await openDocumentStore()), question, today);
    if (documentAnswer !== null) return documentAnswer;
  }
  if (isCloudflareRuntime()) {
    return answerQuestionFromRetriever(question, today, async (filter) => cloudRetrieveReceipts(await ensureCloudDatabase(), filter), { phraser: deps.phraser, env: deps.env });
  }
  const { getDb } = await import('../db/connection');
  return answerQuestion(deps.db ?? getDb(), question, today, { phraser: deps.phraser, env: deps.env });
}

/** 200 for `answered` and `not_found` (not found is an answer, not an error). */
export async function handleAsk(request: Request, deps: AskDeps = {}): Promise<Response> {
  const forbidden = rejectPassphraseHeader(request);
  if (forbidden !== null) return forbidden;
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return json({ error: 'invalid_request' }, 400);
  }
  const parsed = AskRequestSchema.safeParse(raw);
  if (!parsed.success) return json({ error: 'invalid_request' }, 400);

  try {
    return json(await answerFromVault(parsed.data.question, deps), 200);
  } catch (e) {
    // A template answer that failed verification is a bug. The answer is never sent, and its
    // content is not leaked: the problems are logged on the server only.
    if (e instanceof UngroundedAnswerError) {
      console.error('[ask] ungrounded template answer:', e.problems);
      return json({ error: 'ungrounded_answer' }, 500);
    }
    throw e;
  }
}
