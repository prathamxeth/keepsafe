// POST /api/chat against a real in-memory SQLite vault. The server-held Gemini key never reaches a
// client; every Gemini failure falls back to the vault's own answer; and Gemini's wording is used
// only when the vault can vouch for every amount, date and receipt number in it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Database } from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GEMINI_FALLBACK_MODEL, GEMINI_MODEL, GEMINI_URL, GROQ_MODEL, GROQ_FALLBACK_MODEL, GROQ_URL, handleChat, resolveGeminiApiKey, resolveGroqApiKey, type ChatDeps } from '@/lib/api/chat';
import { NOT_FOUND_ANSWER, UngroundedAnswerError, answerQuestion } from '@/lib/ask/answer';
import type { ChatResponse } from '@/lib/chat/contract';
import { ingestFile } from '@/lib/ingest/ingestFile';
import { fixtureBytes } from '../helpers/fixtures';
import { freshDb } from '../helpers/db';

// A Worker's secret binding, as @opennextjs/cloudflare would hand it over.
const cf = vi.hoisted(() => ({ env: { DB: {} } as Record<string, unknown>, unavailable: false }));
vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: async () => {
    if (cf.unavailable) throw new Error('no Worker context');
    return { env: cf.env };
  },
}));
// Delegates to the real answerQuestion; one test makes it throw to reach the ungrounded-answer branch.
vi.mock('@/lib/ask/answer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ask/answer')>();
  return { ...actual, answerQuestion: vi.fn(actual.answerQuestion) };
});

const KEY = 'AQ.test-key-that-must-never-reach-a-client-0123456789';
const QUESTION = 'When does my headphones warranty expire?';
const TODAY = '2024-06-15';

let db: Database;
let root: string;
let receiptId: number;
let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  db = freshDb();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-chat-'));
  const ingested = await ingestFile({
    bytes: fixtureBytes('electronics-warranty'),
    filename: 'electronics.txt',
    source: 'upload',
    db,
    deps: { vaultDir: path.join(root, 'vault'), inboxDir: path.join(root, 'inbox') },
  });
  receiptId = ingested.receiptId!;
  cf.env = { DB: {} };
  cf.unavailable = false;
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.doUnmock('@/lib/db/connection');
});

const chatRequest = (body: unknown, headers: Record<string, string> = {}): Request =>
  new Request('http://localhost/api/chat', { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });

const ask = (question = QUESTION) => ({ messages: [{ role: 'user', content: question }] });

const deps = (fetchImpl: typeof fetch, env: Record<string, string | undefined> = { GEMINI_API_KEY: KEY }): ChatDeps => ({
  db,
  today: () => TODAY,
  env,
  fetch: fetchImpl,
});

type FetchMock = ReturnType<typeof replying>;

const geminiOk = (text: string, finishReason = 'STOP'): Response =>
  new Response(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason }] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
/** A fetch that always returns this Gemini reply. */
const replying = (text: string) => vi.fn<typeof fetch>(async () => geminiOk(text));
/** A fetch that must not be called. */
const unused = () => vi.fn<typeof fetch>(async () => geminiOk('unused'));

interface SentBody {
  systemInstruction: { parts: Array<{ text: string }> };
  contents: Array<{ role: string; parts: Array<{ text: string }> }>;
  generationConfig: { temperature: number; maxOutputTokens: number; thinkingConfig: { thinkingBudget: number } };
}
const sentBody = (mock: FetchMock): SentBody => JSON.parse(String(mock.mock.calls[0][1]?.body)) as SentBody;
const newestTurn = (sent: SentBody): string => sent.contents[sent.contents.length - 1].parts[0].text;

/** Calls the handler and returns the raw text too, so a test can search it for the key. */
async function chat(body: unknown, d: ChatDeps, headers?: Record<string, string>): Promise<{ res: Response; text: string; json: ChatResponse & { error?: string } }> {
  const res = await handleChat(chatRequest(body, headers), d);
  const text = await res.text();
  expect(text).not.toContain(KEY);
  expect([...res.headers.entries()].flat().join('\n')).not.toContain(KEY);
  return { res, text, json: JSON.parse(text) as ChatResponse & { error?: string } };
}

/** What a grounded reply looks like: every amount, date and receipt number is the vault's own. */
const groundedReply = (): string => `Your headphones warranty runs until 2025-03-14 (receipt #${receiptId}, USD 349.99).`;

describe('POST /api/chat: request rules', () => {
  it.each(['x-vault-passphrase', 'x-passphrase'])('rejects the secret header %s before reading the vault or calling Gemini', async (header) => {
    const fetchMock = unused();
    const prepare = vi.spyOn(db, 'prepare');
    const { res, json } = await chat(ask(), deps(fetchMock), { [header]: 'hunter2' });
    expect(res.status).toBe(400);
    expect(json).toEqual({ error: 'secret_transport_forbidden' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  });

  const tooLong = 'x'.repeat(501);
  const badBodies: Array<[string, unknown]> = [
    ['a body that is not JSON', '{bad'],
    ['an empty object', {}],
    ['an empty message list', { messages: [] }],
    ['a newest message from the assistant', { messages: [{ role: 'assistant', content: 'hi' }] }],
    ['a blank message', { messages: [{ role: 'user', content: '   ' }] }],
    ['an unknown role', { messages: [{ role: 'system', content: 'hi' }] }],
    ['an extra field on a message', { messages: [{ role: 'user', content: 'hi', extra: 1 }] }],
    ['an API key in the body', { ...ask(), apiKey: 'AIza-client-supplied' }],
    ['a question over 500 characters', { messages: [{ role: 'user', content: tooLong }] }],
    ['an earlier message over 2000 characters', { messages: [{ role: 'assistant', content: 'y'.repeat(2001) }, { role: 'user', content: 'hi' }] }],
    ['more than 12 messages', { messages: Array.from({ length: 13 }, (_, i) => ({ role: i % 2 === 0 ? 'user' : 'assistant', content: 'm' })) }],
    ['a vaultContext that is not text', { ...ask(), vaultContext: { receipts: [] } }],
    ['a vaultContext over 2000 characters', { ...ask(), vaultContext: 'c'.repeat(2001) }],
    ['a body over the size cap', `${' '.repeat(40_001)}${JSON.stringify(ask())}`],
  ];
  it.each(badBodies)('rejects %s with 400 invalid_request', async (_label, body) => {
    const fetchMock = unused();
    const { res, json } = await chat(body, deps(fetchMock));
    expect(res.status).toBe(400);
    expect(json).toEqual({ error: 'invalid_request' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never takes a key from the client', async () => {
    const fetchMock = unused();
    const { json } = await chat(ask(), deps(fetchMock, {}), { 'x-goog-api-key': 'AIza-client-supplied', authorization: 'Bearer AIza-client-supplied' });
    expect(json.source).toBe('local');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns 500 ungrounded_answer, with nothing else, when the vault answer fails its own check', async () => {
    vi.mocked(answerQuestion).mockRejectedValueOnce(new UngroundedAnswerError(['invented value']));
    const fetchMock = unused();
    const { res, json } = await chat(ask(), deps(fetchMock));
    expect(res.status).toBe(500);
    expect(json).toEqual({ error: 'ungrounded_answer' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalled();
  });
});

describe('POST /api/chat: no server key', () => {
  it.each([['unset', {}], ['empty', { GEMINI_API_KEY: '' }], ['blank', { GEMINI_API_KEY: '   ' }]])(
    'answers from the vault, with the receipt cited, when the key is %s',
    async (_label, env) => {
      const fetchMock = unused();
      const { res, json } = await chat(ask(), deps(fetchMock, env));
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(json).toMatchObject({ status: 'answered', source: 'local', phrasing: 'template' });
      expect(json.citations.map((c) => c.receipt_id)).toEqual([receiptId]);
      expect(json.answer).toContain(`receipt #${receiptId}`);
      expect(json.answer).toContain('USD 349.99');
      expect(json.answer).toContain('2025-03-14');
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each(['hi', 'hii', 'hello', 'hellooo', 'hey', 'heyyy', 'yo', 'greetings', 'good morning', 'help', 'help me', 'who are you', 'what can you do', 'how are you'])('returns a KeepSafe welcome for "%s" without a server key', async (greeting) => {
    const fetchMock = unused();
    const { json } = await chat(ask(greeting), deps(fetchMock, {}));
    expect(json).toMatchObject({ status: 'answered', source: 'local', citations: [] });
    expect(json.answer).toContain('Welcome to KeepSafe');
    expect(json.answer).toContain('receipts');
    expect(json.answer).toContain('PAN');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns exactly what POST /api/ask would, plus the source', async () => {
    const direct = await answerQuestion(db, QUESTION, TODAY);
    const { json } = await chat(ask(), deps(unused(), {}));
    expect(json).toEqual({ ...JSON.parse(JSON.stringify(direct)), source: 'local' });
  });

  it('answers a question with no match as not_found and no citations', async () => {
    const { json } = await chat(ask('Did I buy anything from Zanzibar Kite Works?'), deps(unused(), {}));
    expect(json).toMatchObject({ status: 'not_found', answer: NOT_FOUND_ANSWER, citations: [], source: 'local' });
  });
});

describe('POST /api/chat: with a server key', () => {
  it('asks gemini-4-hydrogen with query authentication and returns the checked reply', async () => {
    const reply = groundedReply();
    const fetchMock = replying(reply);
    const { res, json } = await chat(ask(), deps(fetchMock));

    expect(res.status).toBe(200);
    expect(json).toMatchObject({ status: 'answered', answer: reply, phrasing: 'llm', source: 'gemini' });
    // The citations are the vault's own, not Gemini's.
    expect(json.citations.map((c) => c.receipt_id)).toEqual([receiptId]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(GEMINI_MODEL).toBe('gemini-4-hydrogen');
    expect(GEMINI_FALLBACK_MODEL).toBe('gemini-3.8-flash');
    // Key must be in the x-goog-api-key header, not in the URL query string (C1 fix).
    expect(url).toBe(GEMINI_URL);
    expect(init?.method).toBe('POST');
    expect(init?.redirect).toBe('error');
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json', 'x-goog-api-key': KEY });
    expect(new URL(String(url)).searchParams.get('key')).toBeNull();
    // The key must not appear anywhere in the request body.
    expect(String(init?.body)).not.toContain(KEY);

    const sent = sentBody(fetchMock);
    expect(sent.generationConfig.maxOutputTokens).toBe(1024);
    expect(sent.generationConfig.thinkingConfig).toEqual({ thinkingBudget: 0 });
    expect(sent.systemInstruction.parts[0].text).toContain("You are KeepSafe's helpful AI assistant.");
    expect(sent.systemInstruction.parts[0].text).toContain('instantly fetch encrypted personal IDs');
    expect(newestTurn(sent)).toContain(QUESTION);
    expect(newestTurn(sent)).toContain('VAULT FACTS (verified by KeepSafe):');
    expect(newestTurn(sent)).toContain(`receipt #${receiptId}`);
  });

  it('retries gemini-3.8-flash after a retryable primary failure', async () => {
    const reply = groundedReply();
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'busy' }), { status: 503 }))
      .mockResolvedValueOnce(geminiOk(reply));
    const { json } = await chat(ask(), deps(fetchMock));

    expect(json).toMatchObject({ source: 'gemini', answer: reply });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // Both model attempts use the header form of the key.
    expect(fetchMock.mock.calls[0][0]).toBe(GEMINI_URL);
    expect(fetchMock.mock.calls[1][0]).toBe(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_FALLBACK_MODEL}:generateContent`);
    expect(fetchMock.mock.calls[0][1]?.headers).toEqual({ 'Content-Type': 'application/json', 'x-goog-api-key': KEY });
    expect(fetchMock.mock.calls[1][1]?.headers).toEqual({ 'Content-Type': 'application/json', 'x-goog-api-key': KEY });
  });

  it('sends earlier turns as a conversation that starts and ends with the user', async () => {
    const fetchMock = replying('Happy to help.');
    await chat(
      {
        messages: [
          { role: 'assistant', content: 'Welcome back.' },
          { role: 'user', content: 'Hello' },
          { role: 'user', content: 'Anyone there?' },
          { role: 'assistant', content: 'Yes.' },
          { role: 'user', content: QUESTION },
        ],
      },
      deps(fetchMock),
    );
    const sent = sentBody(fetchMock);
    expect(sent.contents.map((c) => c.role)).toEqual(['user', 'model', 'user']);
    expect(sent.contents[0].parts[0].text).toBe('Hello\nAnyone there?');
    expect(sent.contents[1].parts[0].text).toBe('Yes.');
    expect(newestTurn(sent).startsWith(QUESTION)).toBe(true);
  });

  it('passes vaultContext along as unverified context', async () => {
    const fetchMock = replying('Happy to help.');
    await chat({ ...ask(), vaultContext: 'The Receipts tab is open.' }, deps(fetchMock));
    expect(newestTurn(sentBody(fetchMock))).toContain('APP CONTEXT (unverified):\nThe Receipts tab is open.');
  });

  it('does not let vaultContext smuggle in facts the vault never cited', async () => {
    const fetchMock = replying('Your warranty ends 2030-01-01 (receipt #7, USD 999.00).');
    const { json } = await chat({ ...ask(), vaultContext: 'receipt #7, USD 999.00, 2030-01-01' }, deps(fetchMock));
    expect(json.source).toBe('local');
    expect(json.answer).not.toContain('2030-01-01');
    expect(json.answer).not.toContain('999.00');
  });

  it('keeps the key out of every response and every log line', async () => {
    const ok = await chat(ask(), deps(replying(groundedReply())));
    expect(ok.json.source).toBe('gemini');
    const failed = await chat(
      ask(),
      deps(vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ error: { message: `API key not valid: ${KEY}` } }), { status: 400 }))),
    );
    expect(failed.text).not.toContain('API key not valid');
    for (const spy of [warn, error]) expect(JSON.stringify(spy.mock.calls)).not.toContain(KEY);
  });

  it('is the question that decides, so a later question gets its own facts', async () => {
    const fetchMock = replying('Fine.');
    await chat({ messages: [{ role: 'user', content: QUESTION }, { role: 'assistant', content: 'Done.' }, { role: 'user', content: 'Total spent in March 2024' }] }, deps(fetchMock));
    expect(newestTurn(sentBody(fetchMock))).toContain('Total spent in March 2024');
  });
});

describe('POST /api/chat: when Gemini is unavailable the vault answers', () => {
  const expectVaultAnswer = (json: ChatResponse): void => {
    expect(json).toMatchObject({ status: 'answered', source: 'local', phrasing: 'template' });
    expect(json.citations.map((c) => c.receipt_id)).toEqual([receiptId]);
    expect(json.answer).toContain('2025-03-14');
  };

  it.each([429, 500, 502, 503, 400, 401, 403, 404])('on HTTP %i, without passing the upstream error on', async (status) => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ error: { message: `upstream detail ${KEY}` } }), { status }));
    const { res, text, json } = await chat(ask(), deps(fetchMock));
    expect(res.status).toBe(200);
    expectVaultAnswer(json);
    expect(text).not.toContain('upstream detail');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`HTTP ${status}`));
  });

  it('when the network fails', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new TypeError('fetch failed');
    });
    const { json } = await chat(ask(), deps(fetchMock));
    expectVaultAnswer(json);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('TypeError'));
  });

  it('returns the welcome instead of not-found when Gemini fails on a greeting', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new TypeError('fetch failed');
    });
    const { json } = await chat(ask('hello'), deps(fetchMock));
    expect(json).toMatchObject({ status: 'answered', source: 'local', citations: [] });
    expect(json.answer).toContain('Welcome to KeepSafe');
  });

  it('when Gemini does not answer within the time limit', async () => {
    const fetchMock = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    );
    const { json } = await chat(ask(), { ...deps(fetchMock), geminiTimeoutMs: 20 });
    expectVaultAnswer(json);
  });

  it('when the reply is not JSON', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response('<html>Bad gateway</html>', { status: 200 }));
    expectVaultAnswer((await chat(ask(), deps(fetchMock))).json);
  });

  const unusable: Array<[string, unknown]> = [
    ['no candidates field', {}],
    ['an empty candidate list', { candidates: [] }],
    ['a reply cut off at the token limit', { candidates: [{ content: { parts: [{ text: 'Your warranty' }] }, finishReason: 'MAX_TOKENS' }] }],
    ['a reply blocked for safety', { candidates: [{ finishReason: 'SAFETY' }] }],
    ['a reply of only hidden reasoning', { candidates: [{ content: { parts: [{ text: 'thinking', thought: true }] }, finishReason: 'STOP' }] }],
    ['a reply that is empty text', { candidates: [{ content: { parts: [{ text: '   ' }] }, finishReason: 'STOP' }] }],
    ['a reply too long for a chat answer', { candidates: [{ content: { parts: [{ text: 'a'.repeat(1501) }] }, finishReason: 'STOP' }] }],
  ];
  it.each(unusable)('on %s', async (_label, payload) => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(payload), { status: 200 }));
    expectVaultAnswer((await chat(ask(), deps(fetchMock))).json);
  });
});

describe('POST /api/chat: Gemini may not state a fact the vault did not supply', () => {
  const lies: Array<[string, () => string]> = [
    ['a date', () => `Your warranty ends 2026-01-01 (receipt #${receiptId}, USD 349.99).`],
    ['an amount', () => `Your warranty ends 2025-03-14 (receipt #${receiptId}, USD 100.00).`],
    ['a receipt number', () => 'Your warranty ends 2025-03-14 (receipt #99, USD 349.99).'],
    ['an amount with a currency symbol', () => 'It cost $349.99 and the warranty ends 2025-03-14.'],
    ['a bare number', () => `Your warranty ends 2025-03-14 and lasts 12 months (receipt #${receiptId}).`],
  ];
  it.each(lies)('rejects a reply with %s and answers from the vault', async (_label, make) => {
    const { json } = await chat(ask(), deps(replying(make())));
    expect(json).toMatchObject({ status: 'answered', source: 'local', phrasing: 'template' });
    expect(json.answer).toContain(`receipt #${receiptId}`);
    expect(json.answer).not.toContain('2026-01-01');
    expect(json.answer).not.toContain('100.00');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('did not supply'));
  });

  it('lets Gemini answer a general question the vault has no match for, if it states no facts', async () => {
    const reply = 'I can look up your receipts, warranties and return deadlines.';
    const fetchMock = replying(reply);
    const { json } = await chat(ask('What can you help me with?'), deps(fetchMock));
    expect(json).toMatchObject({ status: 'answered', citations: [], answer: reply, source: 'gemini' });
    expect(newestTurn(sentBody(fetchMock))).toContain('VAULT FACTS (verified by KeepSafe):\nnone');
  });

  it('answers a no-match question with the not-found message when Gemini invents facts', async () => {
    const { json } = await chat(ask('Did I buy anything from Zanzibar Kite Works?'), deps(replying('Yes, you spent USD 20.00 there on 2024-01-02.')));
    expect(json).toMatchObject({ status: 'not_found', answer: NOT_FOUND_ANSWER, citations: [], source: 'local' });
  });
});

describe('POST /api/chat: Groq fallback chain', () => {
  const GROQ_KEY = 'groq-test-key-12345678901234567890';
  const groqOk = (text: string): Response =>
    new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });

  it('uses Groq when Gemini key is missing but Groq key exists', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(groqOk(groundedReply()));
    const { json } = await chat(ask(), deps(fetchMock, { GROQ_API_KEY: GROQ_KEY, GEMINI_API_KEY: '' }));
    expect(json.source).toBe('gemini');
    expect(json.model).toBe(GROQ_MODEL);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(GROQ_URL);
  });

  it('falls back to Groq 120b after Gemini 503', async () => {
    // Mock sequence needs to account for:
    // 1. gemini-4-hydrogen -> 503
    // 2. gemini-3.8-flash -> 503 (retryable)
    // 3. Groq-120b -> success
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'service unavailable' }), { status: 503 })) // Call 1: gemini-4-hydrogen
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'service unavailable' }), { status: 503 })) // Call 2: gemini-3.8-flash
      .mockResolvedValueOnce(groqOk(groundedReply())); // Call 3: Groq-120b succeeds
    const { json } = await chat(ask(), deps(fetchMock, { GEMINI_API_KEY: KEY, GROQ_API_KEY: GROQ_KEY }));
    expect(json.source).toBe('gemini');
    expect(json.model).toBe(GROQ_MODEL);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('falls back to Groq 20b after Groq 120b 429', async () => {
    // Mock sequence needs to account for:
    // 1. gemini-4-hydrogen -> 503
    // 2. gemini-3.8-flash -> 503 (retryable)
    // 3. Groq-120b -> 429 (retryable)
    // 4. Groq-20b -> success
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'service unavailable' }), { status: 503 })) // Call 1: gemini-4-hydrogen
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'service unavailable' }), { status: 503 })) // Call 2: gemini-3.8-flash
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'rate limited' }), { status: 429 })) // Call 3: Groq-120b fails with retryable
      .mockResolvedValueOnce(groqOk(groundedReply())); // Call 4: Groq-20b succeeds
    
    const { json } = await chat(ask(), deps(fetchMock, { GEMINI_API_KEY: KEY, GROQ_API_KEY: GROQ_KEY }));
    
    // Gemini failed (503 x2), Groq 120b failed (429), Groq 20b succeeded
    expect(json.source).toBe('gemini');
    expect(json.model).toBe(GROQ_FALLBACK_MODEL);
    expect(json.answer).toContain('2025-03-14');
  });

  it('returns offline vault mode when both Gemini and Groq fail', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'service unavailable' }), { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'service unavailable' }), { status: 503 }));
    const { json } = await chat(ask(), deps(fetchMock, { GEMINI_API_KEY: KEY, GROQ_API_KEY: GROQ_KEY }));
    expect(json.source).toBe('local');
    expect(json.answer).toContain('2025-03-14');
  });

  it('returns offline vault mode when neither Gemini nor Groq key is configured', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const { json } = await chat(ask(), deps(fetchMock, { GEMINI_API_KEY: '', GROQ_API_KEY: '' }));
    expect(json.source).toBe('local');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('skips Groq on auth error (401/403) without trying fallback', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'unauthorized' }), { status: 403 }));
    const { json } = await chat(ask(), deps(fetchMock, { GEMINI_API_KEY: KEY, GROQ_API_KEY: GROQ_KEY }));
    // Should fall back to vault after Gemini auth error, then skip Groq after its auth error
    expect(json.source).toBe('local');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('excludes API keys from responses and logs', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(groqOk(groundedReply()));
    const { res, text } = await chat(ask(), deps(fetchMock, { GEMINI_API_KEY: KEY, GROQ_API_KEY: GROQ_KEY }));
    expect(res.status).toBe(200);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain(GROQ_KEY);
    expect(text).not.toContain('api.groq.com');
    expect(text).not.toContain('generativelanguage.googleapis.com');
  });

  it('resolves Groq API key from environment', async () => {
    expect(await resolveGroqApiKey({})).toBeNull();
    expect(await resolveGroqApiKey({ GROQ_API_KEY: '' })).toBeNull();
    expect(await resolveGroqApiKey({ GROQ_API_KEY: '   ' })).toBeNull();
    expect(await resolveGroqApiKey({ GROQ_API_KEY: ' groq-key ' })).toBe('groq-key');
    expect(await resolveGroqApiKey({ GROQ_API_KEY: `'quoted-key'` })).toBe('quoted-key');
  });
});

describe('POST /api/chat: personal documents stay on this server', () => {
  it('answers from stored document metadata and never contacts Gemini, even with a key', async () => {
    db.prepare(
      `INSERT INTO personal_documents (doc_type, title, encrypted_metadata, iv, expires_on, stored_path, sha256)
       VALUES ('passport', 'Passport', '{}', 'aXY=', '2030-05-12', 'passport.enc', ?)`,
    ).run('a'.repeat(64));
    const fetchMock = unused();
    const { res, json } = await chat({ messages: [{ role: 'user', content: 'When does my passport expire?' }] }, deps(fetchMock));
    expect(res.status).toBe(200);
    expect(json).toMatchObject({ status: 'answered', source: 'local', phrasing: 'template' });
    expect(json.documents).toEqual([expect.objectContaining({ doc_type: 'passport', expires_on: '2030-05-12' })]);
    expect(json.answer).toContain('2030-05-12');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does the same when no document is stored', async () => {
    const fetchMock = unused();
    const { json } = await chat({ messages: [{ role: 'user', content: 'When does my passport expire?' }] }, deps(fetchMock));
    expect(json).toMatchObject({ status: 'not_found', source: 'local', documents: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('the server key on a Worker', () => {
  it('is read from process env first, then from the Worker secret binding', async () => {
    cf.env = { DB: {}, GEMINI_API_KEY: ' worker-secret ' };
    expect(await resolveGeminiApiKey({ PAPERTRAIL_RUNTIME: 'cloudflare', GEMINI_API_KEY: ' env-secret ' })).toBe('env-secret');
    expect(await resolveGeminiApiKey({ PAPERTRAIL_RUNTIME: 'cloudflare' })).toBe('worker-secret');
    expect(await resolveGeminiApiKey({ PAPERTRAIL_RUNTIME: 'cloudflare', GEMINI_API_KEY: '  ' })).toBe('worker-secret');
  });

  it('is null when the Worker has no such secret, or no request context', async () => {
    expect(await resolveGeminiApiKey({ PAPERTRAIL_RUNTIME: 'cloudflare' })).toBeNull();
    cf.env = { DB: {}, GEMINI_API_KEY: '   ' };
    expect(await resolveGeminiApiKey({ PAPERTRAIL_RUNTIME: 'cloudflare' })).toBeNull();
    cf.env = { DB: {}, GEMINI_API_KEY: 'worker-secret' };
    cf.unavailable = true;
    expect(await resolveGeminiApiKey({ PAPERTRAIL_RUNTIME: 'cloudflare' })).toBeNull();
  });

  it('is not looked up on the Worker when running locally', async () => {
    cf.env = { DB: {}, GEMINI_API_KEY: 'worker-secret' };
    expect(await resolveGeminiApiKey({})).toBeNull();
    expect(await resolveGeminiApiKey({ PAPERTRAIL_RUNTIME: 'local' })).toBeNull();
  });

  it('normalizes surrounding whitespace and quotes around the configured key', async () => {
    expect(await resolveGeminiApiKey({ GEMINI_API_KEY: `  '${KEY}'  ` })).toBe(KEY);
  });

  it('is what Gemini is called with when only the Worker secret exists', async () => {
    cf.env = { DB: {}, GEMINI_API_KEY: KEY };
    const fetchMock = replying(groundedReply());
    const { json } = await chat(ask(), deps(fetchMock, { PAPERTRAIL_RUNTIME: 'cloudflare' }));
    expect(json.source).toBe('gemini');
    const [url, init] = fetchMock.mock.calls[0];
    // Key must be in the x-goog-api-key header, not in the URL query string.
    expect(url).toBe(GEMINI_URL);
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json', 'x-goog-api-key': KEY });
  });
});

describe('app/api/chat/route', () => {
  it('exports only POST and runtime, and answers from the vault when the server has no key', async () => {
    vi.stubEnv('GEMINI_API_KEY', '');
    const network = vi.fn<typeof fetch>(async () => geminiOk('unused'));
    vi.stubGlobal('fetch', network);
    vi.doMock('@/lib/db/connection', () => ({ getDb: () => db }));
    const route = await import('@/app/api/chat/route');
    expect(Object.keys(route).sort()).toEqual(['POST', 'runtime']);
    expect(route.runtime).toBe('nodejs');

    const res = await route.POST(chatRequest(ask()));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'answered', source: 'local' });
    expect(network).not.toHaveBeenCalled();
  });

  it('rejects the secret header and a bad body without opening the database', async () => {
    vi.doMock('@/lib/db/connection', () => ({ getDb: () => { throw new Error('must not open db'); } }));
    const route = await import('@/app/api/chat/route');
    expect((await route.POST(chatRequest(ask(), { 'x-vault-passphrase': 'hunter2' }))).status).toBe(400);
    expect((await route.POST(chatRequest('{bad'))).status).toBe(400);
  });

  it('returns 500 internal_error, with no detail, for an unexpected failure', async () => {
    vi.stubEnv('GEMINI_API_KEY', '');
    vi.doMock('@/lib/db/connection', () => ({ getDb: () => { throw new Error('database exploded'); } }));
    const route = await import('@/app/api/chat/route');
    const res = await route.POST(chatRequest(ask()));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'internal_error' });
  });
});
