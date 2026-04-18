export const SESSION_STATUS_QUERY_ROOT = "sessionStatus" as const;

export function sessionStatusQueryKey(sessionId: string) {
  return [SESSION_STATUS_QUERY_ROOT, sessionId] as const;
}

export type SessionStatusQueryKey = ReturnType<typeof sessionStatusQueryKey>;
