import { durableStreamConnection } from "@durable-streams/tanstack-ai-transport";
import { env } from "@rekn/env/web";
import { useChat } from "@tanstack/ai-react";
import { useCallback, useMemo } from "react";

function getOrCreateActorId(): string {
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

function buildApiUrl(path: string): string {
  return new URL(path, env.VITE_SERVER_URL).toString();
}

export function useAgentSession(sessionId: string) {
  const actorId = useMemo(() => getOrCreateActorId(), []);
  const connection = useMemo(
    () =>
      durableStreamConnection({
        sendUrl: buildApiUrl(
          `/api/agent-sessions/${encodeURIComponent(sessionId)}/message`
        ),
        readUrl: buildApiUrl(
          `/api/agent-sessions/${encodeURIComponent(sessionId)}/stream`
        ),
      }),
    [sessionId]
  );

  const chat = useChat({
    id: sessionId,
    connection,
    live: true,
    body: { actorId },
  });

  const sendMessage = useCallback(
    async (content: string) => {
      await chat.sendMessage(content);
    },
    [chat]
  );

  return {
    actorId,
    error: chat.error?.message ?? null,
    isSending: chat.isLoading,
    messages: chat.messages,
    sendMessage,
    sessionGenerating: chat.sessionGenerating,
    status: chat.connectionStatus,
  };
}
