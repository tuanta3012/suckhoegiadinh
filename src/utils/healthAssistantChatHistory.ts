/**
 * healthAssistantChatHistory.ts
 * Manages persistent conversation history for Health Assistant (both text chat and voice turns)
 * per family member, bounded for localStorage safety.
 */

export interface ChatAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  dataUrl?: string; // Thumbnail preview for UI
  base64Data?: string; // Raw base64 data for Gemini inlineData
}

export interface HealthAssistantCitation {
  id?: string;
  title: string;
  date?: string;
  excerpt?: string;
  recordId?: string;
}

export interface ChatMessage {
  id?: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp?: string;
  citations?: HealthAssistantCitation[];
  attachments?: ChatAttachment[];
  source?: 'chat' | 'voice';
}

const STORAGE_PREFIX = 'health_chat_history_v1';
const MAX_PERSISTED_MESSAGES = 60;
const MAX_PERSISTED_DATAURL_LENGTH = 35000; // ~25KB max thumbnail string for localStorage safety

function getStorageKey(userEmail?: string | null, memberId?: string | null): string {
  const cleanEmail = (userEmail || 'default_user').trim().toLowerCase().replace(/[^a-z0-9_.-]/g, '_');
  const cleanMemberId = (memberId || 'all').trim();
  return `${STORAGE_PREFIX}_${cleanEmail}_${cleanMemberId}`;
}

/**
 * Sanitizes messages before writing to localStorage to prevent quota exhaustion:
 * - Retains latest MAX_PERSISTED_MESSAGES
 * - Strips bulky base64Data from attachments
 * - Truncates or omits overly large dataUrls
 */
function sanitizeMessagesForStorage(messages: ChatMessage[]): ChatMessage[] {
  const sliced = messages.slice(-MAX_PERSISTED_MESSAGES);
  return sliced.map((msg) => {
    const sanitizedMsg: ChatMessage = {
      id: msg.id,
      role: msg.role,
      text: msg.text,
      timestamp: msg.timestamp,
      citations: msg.citations && msg.citations.length > 0 ? msg.citations : undefined,
      source: msg.source,
    };

    if (msg.attachments && msg.attachments.length > 0) {
      sanitizedMsg.attachments = msg.attachments.map((att) => ({
        id: att.id,
        name: att.name,
        mimeType: att.mimeType,
        size: att.size,
        dataUrl:
          att.dataUrl && att.dataUrl.length <= MAX_PERSISTED_DATAURL_LENGTH
            ? att.dataUrl
            : undefined,
      }));
    }

    return sanitizedMsg;
  });
}

/**
 * Load chat history for a specific member and user
 */
export function loadChatHistory(userEmail?: string | null, memberId?: string | null): ChatMessage[] {
  if (typeof window === 'undefined' || !window.localStorage) {
    return [];
  }

  const key = getStorageKey(userEmail, memberId);
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    return parsed.filter(
      (m): m is ChatMessage =>
        m && typeof m === 'object' && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string'
    );
  } catch (err) {
    console.warn(`[ChatHistory] Failed to load history for ${key}:`, err);
    return [];
  }
}

/**
 * Save chat history for a specific member and user
 */
export function saveChatHistory(
  userEmail: string | undefined | null,
  memberId: string | undefined | null,
  messages: ChatMessage[]
): void {
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }

  const key = getStorageKey(userEmail, memberId);

  if (!messages || messages.length === 0) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      // ignore
    }
    return;
  }

  try {
    const sanitized = sanitizeMessagesForStorage(messages);
    window.localStorage.setItem(key, JSON.stringify(sanitized));
  } catch (err) {
    // If quota exceeded, attempt to save fewer messages without thumbnails
    console.warn(`[ChatHistory] Quota error saving ${key}, attempting aggressive compression:`, err);
    try {
      const aggressive = messages.slice(-30).map((m) => ({
        id: m.id,
        role: m.role,
        text: m.text,
        timestamp: m.timestamp,
        citations: m.citations,
        source: m.source,
        attachments: m.attachments?.map((a) => ({
          id: a.id,
          name: a.name,
          mimeType: a.mimeType,
          size: a.size,
        })),
      }));
      window.localStorage.setItem(key, JSON.stringify(aggressive));
    } catch (e2) {
      console.error(`[ChatHistory] Could not save even compressed history for ${key}:`, e2);
    }
  }
}

/**
 * Clear chat history for a specific member and user
 */
export function clearChatHistory(userEmail?: string | null, memberId?: string | null): void {
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  const key = getStorageKey(userEmail, memberId);
  try {
    window.localStorage.removeItem(key);
  } catch (err) {
    console.warn(`[ChatHistory] Failed to clear history for ${key}:`, err);
  }
}
