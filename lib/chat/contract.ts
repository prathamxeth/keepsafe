// The chat contract shared by POST /api/chat (server) and GeminiChatPanel (browser). Types and
// limits only: nothing here imports server code, so the browser bundle never pulls any in.
import type { AskResponse } from '../ask/types';

export type ChatRole = 'user' | 'assistant';

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

/** Which engine wrote the answer text: Gemini, or the vault's own deterministic answer. */
export type ChatSource = 'gemini' | 'local';

/**
 * An /api/ask answer plus its source. `status`, `citations` and `documents` always describe what
 * the vault found, whichever engine wrote `answer`.
 */
export interface ChatResponse extends AskResponse {
  source: ChatSource;
  /** Set when Gemini used a named fallback model, so the UI can explain the response path. */
  model?: string;
}

/** Most messages one request may carry. */
export const CHAT_MAX_MESSAGES = 12;
/** What the panel sends: the latest turns, so a long conversation stays inside CHAT_MAX_MESSAGES. */
export const CHAT_HISTORY_LIMIT = 10;
/**
 * Longest message the server accepts, except the newest user message, which is a question and is
 * limited to MAX_QUESTION_LENGTH like POST /api/ask.
 */
export const CHAT_MAX_MESSAGE_CHARS = 2000;
/** Longest optional `vaultContext`. */
export const CHAT_MAX_CONTEXT_CHARS = 2000;
