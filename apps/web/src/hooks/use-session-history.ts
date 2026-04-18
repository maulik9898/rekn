import { useCallback, useSyncExternalStore } from "react";

import { evictSessionCache } from "@/lib/session-cache";

const STORAGE_KEY = "rekn.sessionHistory";

interface SessionEntry {
  id: string;
  lastVisited: number;
}

function getSnapshot(): SessionEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return [];
    }
    return JSON.parse(raw) as SessionEntry[];
  } catch {
    return [];
  }
}

function getServerSnapshot(): SessionEntry[] {
  return [];
}

let cachedSnapshot = getSnapshot();
const listeners = new Set<() => void>();

function notifyAll() {
  for (const l of listeners) {
    l();
  }
}

function subscribe(callback: () => void): () => void {
  // `storage` event only fires in *other* tabs — local writes must notify
  // this tab's subscribers manually via `listeners`.
  listeners.add(callback);
  const handler = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) {
      cachedSnapshot = getSnapshot();
      callback();
    }
  };
  window.addEventListener("storage", handler);
  return () => {
    listeners.delete(callback);
    window.removeEventListener("storage", handler);
  };
}

function persist(entries: SessionEntry[]) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  cachedSnapshot = entries;
  notifyAll();
}

export function useSessionHistory() {
  const sessions = useSyncExternalStore(
    subscribe,
    () => cachedSnapshot,
    getServerSnapshot
  );

  const visit = useCallback((sessionId: string) => {
    const current = getSnapshot();
    if (current.some((s) => s.id === sessionId)) {
      return;
    }
    const updated = [{ id: sessionId, lastVisited: Date.now() }, ...current];
    persist(updated);
  }, []);

  const remove = useCallback((sessionId: string) => {
    const current = getSnapshot();
    persist(current.filter((s) => s.id !== sessionId));
    evictSessionCache(sessionId);
  }, []);

  return { sessions, visit, remove };
}
