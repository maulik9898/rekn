import { useCallback, useSyncExternalStore } from "react";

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

function subscribe(callback: () => void): () => void {
  const handler = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) {
      cachedSnapshot = getSnapshot();
      callback();
    }
  };
  window.addEventListener("storage", handler);
  return () => window.removeEventListener("storage", handler);
}

function persist(entries: SessionEntry[]) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  cachedSnapshot = entries;
}

export function useSessionHistory() {
  const sessions = useSyncExternalStore(
    subscribe,
    () => cachedSnapshot,
    getServerSnapshot
  );

  const visit = useCallback((sessionId: string) => {
    const current = getSnapshot();
    const filtered = current.filter((s) => s.id !== sessionId);
    const updated = [{ id: sessionId, lastVisited: Date.now() }, ...filtered];
    persist(updated);
  }, []);

  const remove = useCallback((sessionId: string) => {
    const current = getSnapshot();
    persist(current.filter((s) => s.id !== sessionId));
  }, []);

  return { sessions, visit, remove };
}
