// Logic of POST /api/chat, the dashboard chat. The vault answers first, from stored receipts. When
// this server has a GEMINI_API_KEY, Gemini then words the reply, and its reply is used only if every
// amount, date and receipt number in it is one the vault supplied. Without a key, or when Gemini is
// slow, down, rate limited or wrong, the vault's own answer is returned, so chat always works.
//
// The key is read here, on the server, at request time. It is never sent to the browser, put in a
// response or written to a log. Keep this file free of Node-only imports: the Worker bundles it too.
import { z } from 'zod';
import { NOT_FOUND_ANSWER, UngroundedAnswerError } from '../ask/answer';
import { MAX_QUESTION_LENGTH } from '../ask/parseQuestion';
import type { AskResponse } from '../ask/types';
import { verifyAnswer } from '../ask/verify';
import { CHAT_MAX_CONTEXT_CHARS, CHAT_MAX_MESSAGE_CHARS, CHAT_MAX_MESSAGES, type ChatMessage, type ChatResponse } from '../chat/contract';
import { getCloudflareEnv, getRuntime } from '../db/driver';
import { answerFromVault, type AskDeps } from './ask';
import { rejectPassphraseHeader } from './passphraseGuard';

export const GEMINI_MODEL = 'gemini-4-hydrogen';
export const GEMINI_FALLBACK_MODEL = 'gemini-3.8-flash';
export const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;
const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';
const GEMINI_MODELS = [GEMINI_MODEL, GEMINI_FALLBACK_MODEL] as const;
export const GROQ_MODEL = 'openai/gpt-oss-120b';
export const GROQ_FALLBACK_MODEL = 'openai/gpt-oss-20b';
export const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const GROQ_MODELS = [GROQ_MODEL, GROQ_FALLBACK_MODEL] as const;
export const GEMINI_TIMEOUT_MS = 15_000;
export const GROQ_TIMEOUT_MS = 12_000;
/** Keep free-tier Groq requests bounded while retaining the newest vault facts. */
export const GROQ_MAX_CONTEXT_CHARS = 1_200;
const GROQ_MAX_HISTORY_MESSAGES = 6;
const GROQ_MAX_HISTORY_MESSAGE_CHARS = 600;
const GROQ_MAX_INPUT_CHARS = 9_000;
/** A longer reply is not a short chat answer, so the vault's own answer is used instead. */
const MAX_REPLY_CHARS = 1500;
/** The most of a request body that is read. The schema limits every field too; this stops a huge body first. */
const MAX_BODY_CHARS = 40_000;

type Env = Record<string, string | undefined>;

// A strict object: any other key is a bad request. The newest message is the question, so it must
// come from the user and be no longer than a question to POST /api/ask may be.
export const ChatRequestSchema = z
  .strictObject({
    messages: z
      .array(z.strictObject({ role: z.enum(['user', 'assistant']), content: z.string().trim().min(1).max(CHAT_MAX_MESSAGE_CHARS) }))
      .min(1)
      .max(CHAT_MAX_MESSAGES),
    /** Optional text from the page. It is advisory only and never a source of facts: see latestTurn(). */
    vaultContext: z.string().trim().max(CHAT_MAX_CONTEXT_CHARS).optional(),
  })
  .refine(({ messages }) => {
    // Zod still runs this check when `messages` was empty (the .min(1) above failed), so tolerate that.
    const newest = messages[messages.length - 1];
    return newest !== undefined && newest.role === 'user' && newest.content.length <= MAX_QUESTION_LENGTH;
  });

export interface ChatDeps extends Omit<AskDeps, 'phraser'> {
  /** Replaces the global fetch for the Gemini call. For tests. */
  fetch?: typeof fetch;
  /** How long to wait for Gemini, in milliseconds. For tests. */
  geminiTimeoutMs?: number;
  /** How long to wait for Groq, in milliseconds. For tests. */
  groqTimeoutMs?: number;
}

const json = (body: unknown, status: number): Response => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/**
 * This server's Gemini key, or null when none is configured. Node reads it from the environment
 * (`.env.local`, or the host's variables). A Worker has it in process.env too and, failing that, as
 * a secret binding on the request context. A blank value counts as unset.
 */
export function normalizeGeminiApiKey(value: string | undefined): string | null {
  let normalized = value?.trim() ?? '';
  while (normalized.length >= 2 && ((normalized.startsWith('"') && normalized.endsWith('"')) || (normalized.startsWith("'") && normalized.endsWith("'")))) {
    normalized = normalized.slice(1, -1).trim();
  }
  return normalized === '' ? null : normalized;
}

export function normalizeGroqApiKey(value: string | undefined): string | null {
  return normalizeGeminiApiKey(value);
}

export async function resolveGroqApiKey(env: Env = process.env): Promise<string | null> {
  return normalizeGroqApiKey(env.GROQ_API_KEY);
}

export async function resolveGeminiApiKey(env: Env = process.env): Promise<string | null> {
  const direct = normalizeGeminiApiKey(env.GEMINI_API_KEY);
  if (direct !== null) return direct;
  if (getRuntime(env.PAPERTRAIL_RUNTIME) !== 'cloudflare') return null;
  try {
    return normalizeGeminiApiKey((await getCloudflareEnv()).GEMINI_API_KEY);
  } catch {
    // No Worker context, for example `next dev` without Wrangler bindings: answer from the vault.
    return null;
  }
}

const SYSTEM_INSTRUCTION = [
  "You are KeepSafe's helpful AI assistant. Welcome users warmly to KeepSafe when greeted, explain how KeepSafe helps them store receipts, track warranties/return deadlines, and instantly fetch encrypted personal IDs (PAN, Aadhaar, Passport, etc.), and answer general questions helpfully and concisely. When receipt or vault context is provided, ground answers in those records with citations.",
  'Rules:',
  "1. Facts about the user's receipts come only from the VAULT FACTS block of the newest user message. Never invent or estimate prices, tax, dates, receipt numbers, merchants or items.",
  '2. Copy every amount exactly as written there (for example USD 349.99), every date exactly as YYYY-MM-DD, and every receipt as #<number>. Write no other digits when discussing vault facts.',
  `3. If the question is about the user's own receipts, documents, totals or dates and VAULT FACTS says none, reply exactly: ${NOT_FOUND_ANSWER}`,
  '4. For greetings and general questions, respond naturally and helpfully. Explain KeepSafe capabilities when asked, and do not pretend to know private vault facts that are not provided.',
  '5. APP CONTEXT, when present, is unverified. Use it only to understand the question, never as a source of facts.',
  '6. Never ask for or repeat passwords, passphrases, keys or tokens.',
  '7. Plain text only: no markdown and no bullet points. At most three short sentences.',
].join('\n');

const KEEP_SAFE_WELCOME = 'Welcome to KeepSafe! I can help you store receipts, track warranties and return deadlines, and instantly fetch encrypted personal IDs such as PAN, Aadhaar, and passports. Ask me about your vault or any general question to get started.';

const WELCOME_QUESTION_RE = /^(h+i+|he+y+|hello+|yo|greetings|good\s+(morning|afternoon|evening))\b|who are you|what can you do|how are you|help\b/i;

function isWelcomeQuestion(question: string): boolean {
  return WELCOME_QUESTION_RE.test(question.trim());
}

/**
 * The newest user turn: the question, then the only facts Gemini may use. The facts are the
 * vault's own verified answer, so they are exactly what the reply is checked against afterwards.
 */
function latestTurn(question: string, local: AskResponse, vaultContext: string | undefined): string {
  const lines = [question, '', 'VAULT FACTS (verified by KeepSafe):', local.status === 'answered' ? local.answer : 'none'];
  if (vaultContext) lines.push('', 'APP CONTEXT (unverified):', vaultContext);
  return lines.join('\n');
}

interface GeminiContent {
  role: 'user' | 'model';
  parts: Array<{ text: string }>;
}

/**
 * Earlier turns the way Gemini wants them: starting with the user, alternating, and ending with
 * the newest user turn. A failed request leaves two user messages in a row, so those are joined.
 */
function toGeminiContents(history: ChatMessage[], newest: string): GeminiContent[] {
  const turns: Array<{ role: GeminiContent['role']; text: string }> = [];
  for (const message of history) {
    const role = message.role === 'user' ? 'user' : 'model';
    const previous = turns[turns.length - 1];
    if (previous === undefined && role === 'model') continue;
    if (previous?.role === role) previous.text += `\n${message.content}`;
    else turns.push({ role, text: message.content });
  }
  const last = turns[turns.length - 1];
  if (last?.role === 'user') last.text += `\n${newest}`;
  else turns.push({ role: 'user', text: newest });
  return turns.map((turn) => ({ role: turn.role, parts: [{ text: turn.text }] }));
}

interface GeminiReply {
  candidates?: Array<{ content?: { parts?: Array<{ text?: unknown; thought?: unknown }> }; finishReason?: unknown }>;
}

const RETRYABLE_GEMINI_STATUS = new Set([408, 429, 500, 502, 503, 504]);
const NON_RETRYABLE_STATUS = new Set([400, 401, 403, 404]);

interface GeminiAttempt {
  text: string | null;
  retryable: boolean;
}

async function askGeminiModel(input: { key: string; model: string; contents: GeminiContent[]; fetchImpl: typeof fetch; timeoutMs: number }): Promise<GeminiAttempt> {
  const url = `${GEMINI_ENDPOINT}/${input.model}:generateContent`;
  try {
    const response = await input.fetchImpl(url, {
      method: 'POST',
      // Use the x-goog-api-key header instead of ?key= to keep the key out of access logs.
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': input.key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
        contents: input.contents,
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 1024,
          thinkingConfig: { thinkingBudget: 0 },
        },
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(input.timeoutMs),
    });
    if (!response.ok) {
      const retryable = RETRYABLE_GEMINI_STATUS.has(response.status);
      const nonRetryable = NON_RETRYABLE_STATUS.has(response.status);
      if (nonRetryable) {
        console.warn(`[chat] Gemini ${input.model} returned non-retryable HTTP ${response.status}; skipping fallback`);
        return { text: null, retryable: false };
      }
      console.warn(`[chat] Gemini ${input.model} answered HTTP ${response.status}${retryable ? '; trying the fallback model' : '; answering from the vault instead'}`);
      return { text: null, retryable };
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      console.warn(`[chat] Gemini ${input.model} returned invalid JSON`);
      return { text: null, retryable: false };
    }
    const parsed = body as GeminiReply;
    const candidate = parsed.candidates?.[0];
    if (candidate?.finishReason !== undefined && candidate.finishReason !== 'STOP') {
      console.warn(`[chat] Gemini ${input.model} stopped early (${String(candidate.finishReason)}); answering from the vault instead`);
      return { text: null, retryable: false };
    }
    const text = (candidate?.content?.parts ?? [])
      .filter((part) => part.thought !== true && typeof part.text === 'string')
      .map((part) => part.text as string)
      .join('')
      .trim();
    if (text === '') {
      console.warn(`[chat] Gemini ${input.model} returned empty content`);
      return { text: null, retryable: false };
    }
    if (text.length > MAX_REPLY_CHARS) {
      console.warn(`[chat] Gemini ${input.model} reply too long (${text.length} chars), truncating to vault answer`);
      return { text: null, retryable: false };
    }
    return { text, retryable: false };
  } catch (error) {
    const isAbort = error instanceof Error && error.name === 'AbortError';
    console.warn(`[chat] Gemini ${input.model} ${isAbort ? 'timed out' : 'was unreachable'} (${error instanceof Error ? error.name : 'error'}); ${isAbort ? 'trying fallback' : 'answering from vault'}`);
    return { text: null, retryable: isAbort };
  }
}

interface GeminiAnswer {
  text: string;
  model: string;
}

/** Tries the primary Gemini model, then the fallback for retryable upstream failures. */
async function askGemini(input: { key: string; contents: GeminiContent[]; fetchImpl: typeof fetch; timeoutMs: number }): Promise<GeminiAnswer | null> {
  for (const model of GEMINI_MODELS) {
    const attempt = await askGeminiModel({ ...input, model });
    if (attempt.text !== null) return { text: attempt.text, model };
    if (!attempt.retryable || model === GEMINI_MODELS[GEMINI_MODELS.length - 1]) return null;
  }
  return null;
}

/** Builds a Groq messages array from history and the current turn, bounded by free-tier TPM limits. */
function toGroqMessages(history: ChatMessage[], newest: string, vaultFacts: string, vaultContext: string | undefined): Array<{ role: 'system' | 'user' | 'assistant'; content: string }> {
  const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [{ role: 'system', content: SYSTEM_INSTRUCTION }];
  // Append vault context and facts to the newest user message, keeping within input limits.
  const boundedFacts = vaultFacts.length > GROQ_MAX_CONTEXT_CHARS ? vaultFacts.slice(0, GROQ_MAX_CONTEXT_CHARS) + '…' : vaultFacts;
  const contextPart = vaultContext ? `\n\nAPP CONTEXT (unverified): ${vaultContext}` : '';
  // Earlier turns: truncate each to stay within token budget.
  for (const msg of history.slice(-GROQ_MAX_HISTORY_MESSAGES)) {
    const truncated = msg.content.length > GROQ_MAX_HISTORY_MESSAGE_CHARS ? msg.content.slice(0, GROQ_MAX_HISTORY_MESSAGE_CHARS) + '…' : msg.content;
    messages.push({ role: msg.role === 'user' ? 'user' : 'assistant', content: truncated });
  }
  // The newest question carries all verified vault facts.
  messages.push({ role: 'user', content: `${newest}\n\nVAULT FACTS (verified by KeepSafe):\n${boundedFacts}${contextPart}` });
  return messages;
}

interface GroqAttempt {
  text: string | null;
  retryable: boolean;
}

async function askGroqModel(input: { key: string; model: string; messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>; fetchImpl: typeof fetch; timeoutMs: number }): Promise<GroqAttempt> {
  try {
    const response = await input.fetchImpl(GROQ_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${input.key}` },
      body: JSON.stringify({
        model: input.model,
        messages: input.messages,
        temperature: 0.2,
        max_completion_tokens: 1024,
      }),
      signal: AbortSignal.timeout(input.timeoutMs),
    });
    if (!response.ok) {
      const retryable = RETRYABLE_GEMINI_STATUS.has(response.status);
      const nonRetryable = NON_RETRYABLE_STATUS.has(response.status);
      // For auth errors (401/403) or bad requests (400/404), don't retry other models - fail fast.
      if (nonRetryable) {
        console.warn(`[chat] Groq ${input.model} returned non-retryable HTTP ${response.status}; skipping fallback`);
        return { text: null, retryable: false };
      }
      console.warn(`[chat] Groq ${input.model} answered HTTP ${response.status}${retryable ? '; trying the fallback model' : '; answering from the vault instead'}`);
      return { text: null, retryable };
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      console.warn(`[chat] Groq ${input.model} returned invalid JSON`);
      return { text: null, retryable: false };
    }
    const parsed = body as { choices?: Array<{ message?: { content?: string } }> };
    const text = parsed.choices?.[0]?.message?.content?.trim() ?? null;
    if (text === '') {
      console.warn(`[chat] Groq ${input.model} returned empty content`);
      return { text: null, retryable: false };
    }
    if (text !== null && text.length > MAX_REPLY_CHARS) {
      console.warn(`[chat] Groq ${input.model} reply too long (${text.length} chars), truncating to vault answer`);
      return { text: null, retryable: false };
    }
    return { text, retryable: false };
  } catch (error) {
    //区分超时错误和其他网络错误
    const isAbort = error instanceof Error && error.name === 'AbortError';
    console.warn(`[chat] Groq ${input.model} ${isAbort ? 'timed out' : 'was unreachable'} (${error instanceof Error ? error.name : 'error'}); ${isAbort ? 'trying fallback' : 'answering from vault'}`);
    return { text: null, retryable: isAbort };
  }
}

interface GroqAnswer {
  text: string;
  model: string;
}

/** Tries the primary Groq model, then the fallback for retryable upstream failures. */
async function askGroq(input: { key: string; messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>; fetchImpl: typeof fetch; timeoutMs: number }): Promise<GroqAnswer | null> {
  for (const model of GROQ_MODELS) {
    const attempt = await askGroqModel({ ...input, model });
    if (attempt.text !== null) return { text: attempt.text, model };
    if (!attempt.retryable || model === GROQ_MODELS[GROQ_MODELS.length - 1]) return null;
  }
  return null;
}

/** 200 with the answer, a source of 'gemini' or 'local', and the vault's own receipt citations. */
export async function handleChat(request: Request, deps: ChatDeps = {}): Promise<Response> {
  const forbidden = rejectPassphraseHeader(request);
  if (forbidden !== null) return forbidden;

  let raw: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_CHARS) return json({ error: 'invalid_request' }, 400);
    raw = JSON.parse(text);
  } catch {
    return json({ error: 'invalid_request' }, 400);
  }
  const parsed = ChatRequestSchema.safeParse(raw);
  if (!parsed.success) return json({ error: 'invalid_request' }, 400);
  const { messages, vaultContext } = parsed.data;
  const question = messages[messages.length - 1].content;

  let local: AskResponse;
  try {
    local = await answerFromVault(question, deps);
  } catch (e) {
    // A template answer that failed verification is a bug. It is never sent, and the problems are
    // logged on the server only.
    if (e instanceof UngroundedAnswerError) {
      console.error('[chat] ungrounded template answer:', e.problems);
      return json({ error: 'ungrounded_answer' }, 500);
    }
    throw e;
  }

  const vaultAnswer = local;
  if (isWelcomeQuestion(question)) {
    local = { ...local, status: 'answered', answer: KEEP_SAFE_WELCOME, citations: [] };
  }

  const fromVault = (): Response => {
    const body: ChatResponse = { ...local, source: 'local' };
    return json(body, 200);
  };

  // A personal-document answer is a fixed template over public metadata. It never leaves this server.
  if (local.documents !== undefined) return fromVault();

  const key = await resolveGeminiApiKey(deps.env);
  if (key === null) {
    // No Gemini key: try Groq directly.
    const groqKey = await resolveGroqApiKey(deps.env);
    if (groqKey !== null) {
      const groqAnswer = await askGroq({
        key: groqKey,
        messages: toGroqMessages(messages.slice(0, -1), question, vaultAnswer.status === 'answered' ? vaultAnswer.answer : 'none', vaultContext),
        fetchImpl: deps.fetch ?? fetch,
        timeoutMs: deps.groqTimeoutMs ?? GROQ_TIMEOUT_MS,
      });
      if (groqAnswer !== null) {
        const checked = verifyAnswer(groqAnswer.text, local.citations);
        if (!checked.ok) {
          console.warn(`[chat] Groq's reply had ${checked.problems.length} fact(s) the vault did not supply; answering from the vault instead`);
          return fromVault();
        }
        const body: ChatResponse = { ...local, answer: groqAnswer.text, phrasing: 'llm', source: 'gemini', model: groqAnswer.model };
        return json(body, 200);
      }
    }
    return fromVault();
  }

  const answer = await askGemini({
    key,
    contents: toGeminiContents(messages.slice(0, -1), latestTurn(question, vaultAnswer, vaultContext)),
    fetchImpl: deps.fetch ?? fetch,
    timeoutMs: deps.geminiTimeoutMs ?? GEMINI_TIMEOUT_MS,
  });
  if (answer === null) {
    // Gemini failed: try Groq as a second chance.
    const groqKey = await resolveGroqApiKey(deps.env);
    if (groqKey !== null) {
      const groqAnswer = await askGroq({
        key: groqKey,
        messages: toGroqMessages(messages.slice(0, -1), question, vaultAnswer.status === 'answered' ? vaultAnswer.answer : 'none', vaultContext),
        fetchImpl: deps.fetch ?? fetch,
        timeoutMs: deps.groqTimeoutMs ?? GROQ_TIMEOUT_MS,
      });
      if (groqAnswer !== null) {
        const checked = verifyAnswer(groqAnswer.text, local.citations);
        if (!checked.ok) {
          console.warn(`[chat] Groq's reply had ${checked.problems.length} fact(s) the vault did not supply; answering from the vault instead`);
          return fromVault();
        }
        const body: ChatResponse = { ...local, answer: groqAnswer.text, phrasing: 'llm', source: 'gemini', model: groqAnswer.model };
        return json(body, 200);
      }
    }
    return fromVault();
  }

  // The reply may contain only amounts, dates and receipt numbers the vault itself cited.
  const checked = verifyAnswer(answer.text, local.citations);
  if (!checked.ok) {
    console.warn(`[chat] Gemini's reply had ${checked.problems.length} fact(s) the vault did not supply; answering from the vault instead`);
    return fromVault();
  }
  const body: ChatResponse = { ...local, answer: answer.text, phrasing: 'llm', source: 'gemini', ...(answer.model === GEMINI_FALLBACK_MODEL ? { model: answer.model } : {}) };
  return json(body, 200);
}
