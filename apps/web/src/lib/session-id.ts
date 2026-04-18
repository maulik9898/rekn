const SESSION_ID_PREFIX = "session-";
const SESSION_PREFIX_RE = /^session-/;

export function newSessionId(): string {
  return `${SESSION_ID_PREFIX}${crypto.randomUUID().slice(0, 8)}`;
}

export function stripSessionPrefix(id: string): string {
  return id.replace(SESSION_PREFIX_RE, "");
}
