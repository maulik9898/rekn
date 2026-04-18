import type { UIMessage } from "@tanstack/ai";

import type { OffsetStore } from "@/lib/durable-stream-connection";

/**
 * Per-session ephemeral state that must survive a `ChatView` unmount/remount
 * (navigating A → B → A). Two things are cached together because they share
 * a lifetime:
 *   - `offset`: last stream offset we saw, so resuming avoids re-replaying
 *     the entire historical event log.
 *   - `messages`: last rendered `chat.messages`. K/V only commits at the end
 *     of each turn, so the `getAgentSessionHistory` snapshot is stale by up
 *     to a whole turn — empty during the first turn. Restoring this on
 *     remount preserves the exact UI state we had on unmount.
 *
 * Bounded by `SESSION_CACHE_MAX`; the `Map`'s insertion order doubles as
 * LRU order. Writes (`touch`) move the entry to the end; overflow evicts
 * from the head.
 */
interface SessionCacheEntry {
  messages?: UIMessage[];
  offset?: string;
}

const SESSION_CACHE_MAX = 50;

const sessionCache = new Map<string, SessionCacheEntry>();

function touch(sessionId: string): SessionCacheEntry {
  const existing = sessionCache.get(sessionId);
  if (existing) {
    sessionCache.delete(sessionId);
    sessionCache.set(sessionId, existing);
    return existing;
  }
  const fresh: SessionCacheEntry = {};
  sessionCache.set(sessionId, fresh);
  while (sessionCache.size > SESSION_CACHE_MAX) {
    const oldest = sessionCache.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    sessionCache.delete(oldest);
  }
  return fresh;
}

export function getCachedMessages(sessionId: string): UIMessage[] | undefined {
  return sessionCache.get(sessionId)?.messages;
}

export function setCachedMessages(
  sessionId: string,
  messages: UIMessage[]
): void {
  touch(sessionId).messages = messages;
}

export function evictSessionCache(sessionId: string): void {
  sessionCache.delete(sessionId);
}

/**
 * Offset store that always resolves through the `sessionId` key rather than
 * capturing the entry object. If LRU eviction drops this session while the
 * store is still in scope (e.g. a background `set()` from a late chunk after
 * the component unmounted), the next `set()` transparently re-creates the
 * entry instead of writing to an orphaned reference.
 */
export function getSessionOffsetStore(sessionId: string): OffsetStore {
  return {
    get: () => sessionCache.get(sessionId)?.offset,
    set: (offset) => {
      touch(sessionId).offset = offset;
    },
  };
}
