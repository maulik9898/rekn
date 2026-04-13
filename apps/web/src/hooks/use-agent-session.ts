import { durableStreamConnection } from "@durable-streams/tanstack-ai-transport";
import { env } from "@rekn/env/web";
import { useChat } from "@tanstack/ai-react";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef } from "react";

import { orpc } from "@/utils/orpc";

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

  const history = useQuery(
    orpc.getAgentSessionHistory.queryOptions({
      input: { sessionId },
    })
  );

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

  // Seed chat with Restate K/V history as a fallback — only once, and only if
  // the durable stream subscription hasn't already provided data. The stream is
  // the primary source of truth (catches up via MESSAGES_SNAPSHOT events).
  // getHistory is a fallback for when the stream has been lost (in-memory restart).
  const seededRef = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: including chat.setMessages causes re-seeding on every message arrival, clobbering live stream state
  useEffect(() => {
    if (
      !seededRef.current &&
      chat.messages.length === 0 &&
      history.data?.messages &&
      history.data.messages.length > 0
    ) {
      seededRef.current = true;
      chat.setMessages(history.data.messages);
    }
  }, [history.data?.messages, chat.messages.length]);

  const sendMessage = useCallback(
    async (content: string) => {
      await chat.sendMessage(content);
    },
    [chat]
  );

  return {
    actorId,
    error: chat.error?.message ?? null,
    isLoading: history.isLoading && chat.messages.length === 0,
    isSending: chat.isLoading,
    messages: chat.messages,
    sendMessage,
    sessionGenerating: chat.sessionGenerating,
    status: chat.connectionStatus,
  };
}
