import { env } from "@rekn/env/web";
import type { UIMessage } from "@tanstack/ai";
import { useChat } from "@tanstack/ai-react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";

import { getOrCreateActorId } from "@/lib/actor-id";
import { durableStreamConnection } from "@/lib/durable-stream-connection";
import {
  getCachedMessages,
  getSessionOffsetStore,
  setCachedMessages,
} from "@/lib/session-cache";
import { orpc } from "@/utils/orpc";

function buildApiUrl(path: string): string {
  return new URL(path, env.VITE_SERVER_URL).toString();
}

/**
 * Single-source-of-truth agent session hook.
 *
 * K/V is the sole source for message history — the durable stream is
 * ephemeral and may not survive a server crash. The route-level component
 * must apply `key={sessionId}` so a new session triggers a full unmount
 * + remount, giving us fresh `initialMessages` and a clean stream teardown
 * via the AbortController wired into the connection below.
 */
export function useAgentSession(sessionId: string) {
  const actorId = useMemo(getOrCreateActorId, []);

  // `initialData` satisfies the query synchronously from the in-memory
  // session cache, so revisiting a chat bypasses Suspense entirely — no
  // 1-2s `getHistory` round-trip to Restate. First-visit sessions (no
  // cache entry) still fall back to the network fetch.
  //
  // React Query only consults `initialData` on the first mount per queryKey;
  // subsequent mounts serve the stored response directly. Meanwhile the
  // in-memory `sessionCache` keeps advancing (we write the latest
  // `chat.messages` on every unmount), so the OR-fallback below keeps using
  // the fresher copy even when React Query would otherwise return the
  // stale first-mount value.
  const history = useSuspenseQuery({
    ...orpc.getAgentSessionHistory.queryOptions({ input: { sessionId } }),
    staleTime: Number.POSITIVE_INFINITY,
    initialData: () => {
      const cached = getCachedMessages(sessionId);
      if (!cached) {
        return;
      }
      return { sessionId, messages: cached };
    },
  });

  const initialMessages = getCachedMessages(sessionId) ?? history.data.messages;
  // When K/V is empty (e.g. a subagent whose turn hasn't committed yet), the
  // durable stream is the only live source — replay lets us hydrate the
  // in-progress transcript on click instead of waiting for new deltas. When
  // K/V has content, skip replay so a stream that was recreated empty
  // (in-memory dev server restart) can't wipe that history with an empty
  // synthetic snapshot.
  const hasHistory = initialMessages.length > 0;

  const connection = useMemo(
    () =>
      durableStreamConnection({
        sendUrl: buildApiUrl(
          `/api/agent-sessions/${encodeURIComponent(sessionId)}/message`
        ),
        readUrl: buildApiUrl(
          `/api/agent-sessions/${encodeURIComponent(sessionId)}/stream`
        ),
        emitSnapshotOnSubscribe: !hasHistory,
        skipReplay: hasHistory,
        offsetStore: getSessionOffsetStore(sessionId),
        // Detect silent SSE hangups (proxy idle-close, TCP half-open, sleep/wake)
        // and reconnect; fall back to long-poll if SSE keeps dying fast.
        sseResilience: {
          minConnectionDuration: 1000,
          maxShortConnections: 3,
        },
        backoffOptions: {
          initialDelay: 500,
          maxDelay: 10_000,
          multiplier: 2,
        },
      }),
    [sessionId, hasHistory]
  );

  const body = useMemo(() => ({ actorId }), [actorId]);

  const chat = useChat({
    id: sessionId,
    connection,
    live: true,
    body,
    initialMessages,
  });

  // Sync the ref inside a committed-phase effect — React 19 concurrent
  // renders can be discarded, so a render-time `messagesRef.current = …`
  // assignment might persist a value that never committed.
  const messagesRef = useRef<UIMessage[]>(initialMessages);
  useEffect(() => {
    messagesRef.current = chat.messages;
  });

  useEffect(() => {
    const controller = new AbortController();
    connection.attachSignal(controller.signal);
    return () => {
      controller.abort();
      if (messagesRef.current.length > 0) {
        setCachedMessages(sessionId, messagesRef.current);
      }
    };
  }, [connection, sessionId]);

  return {
    actorId,
    error: chat.error?.message ?? null,
    isSending: chat.isLoading,
    messages: chat.messages,
    sendMessage: chat.sendMessage,
    status: chat.connectionStatus,
    turnActive: chat.sessionGenerating,
  };
}

export type AgentSessionState = ReturnType<typeof useAgentSession>;
