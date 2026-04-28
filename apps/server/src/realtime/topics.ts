export const REALTIME_PUBSUB = { name: "RealtimePubsub" } as const;

export function agentSessionTopic(sessionId: string): string {
  return `agent-session:${sessionId}`;
}

export function actorLifecycleTopic(actorId: string): string {
  return `actor-lifecycle:${actorId}`;
}
