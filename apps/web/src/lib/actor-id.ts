// actorId identifies the browser session owner. No auth for POC —
// first visit mints a UUID into localStorage; every subsequent tab reuses it.
export function getOrCreateActorId(): string {
  if (typeof window === "undefined") {
    return "browser";
  }

  const storageKey = "rekn.agentSession.actorId";
  const existing = window.localStorage.getItem(storageKey);
  if (existing) {
    return existing;
  }

  const actorId = `user-${crypto.randomUUID().slice(0, 8)}`;
  window.localStorage.setItem(storageKey, actorId);
  return actorId;
}
