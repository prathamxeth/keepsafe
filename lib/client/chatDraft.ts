const CHAT_DRAFT_STORAGE_KEY = 'keepsafe-chat-draft';

/** Keeps an unsent chat question in this browser tab during access re-authentication. */
export function loadChatDraft(): string {
  try {
    return window.sessionStorage.getItem(CHAT_DRAFT_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

export function saveChatDraft(value: string): void {
  try {
    if (value === '') window.sessionStorage.removeItem(CHAT_DRAFT_STORAGE_KEY);
    else window.sessionStorage.setItem(CHAT_DRAFT_STORAGE_KEY, value);
  } catch {
    // Storage can be unavailable in private browsing.
  }
}

export function clearChatDraft(): void {
  saveChatDraft('');
}
