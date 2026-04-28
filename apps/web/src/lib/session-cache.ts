import type { UIMessage } from "@tanstack/ai";

interface SessionCacheEntry {
  messages?: UIMessage[];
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
