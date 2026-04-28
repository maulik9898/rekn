import type { EventMeta } from "@orpc/client";
import type { GetAgentSessionSnapshotResponse } from "@rekn/contracts";
import type { StreamChunk, UIMessage } from "@tanstack/ai";
import { useChat } from "@tanstack/ai-react";
import type { QueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  extractMessageText,
  initialMessagesForSession,
  isTurnActive,
  isTurnStatusChunk,
  latestUserMessage,
  messagesFromSnapshot,
  streamOffsetForLiveSubscribe,
} from "@/lib/agent-session-chat-policy";
import { orpcAgUiConnection } from "@/lib/orpc-ag-ui-connection";
import { getCachedMessages, setCachedMessages } from "@/lib/session-cache";
import { client, orpc } from "@/utils/orpc";

const TERMINAL_RESYNC_DELAY_MS = 200;

interface OffsetRef {
  current: string | undefined;
}

interface UseAgentSessionChatInput {
  actorId: string;
  queryClient: QueryClient;
  sessionId: string;
  snapshot: GetAgentSessionSnapshotResponse;
}

type SetMessages = (messages: UIMessage[]) => void;

function updateOffsetCache(
  offsetRef: OffsetRef,
  eventMeta: EventMeta | undefined
): void {
  if (eventMeta?.id) {
    offsetRef.current = eventMeta.id;
  }
}

function updateOffsetFromSnapshot(
  offsetRef: OffsetRef,
  snapshot: GetAgentSessionSnapshotResponse
): void {
  offsetRef.current = streamOffsetForLiveSubscribe(snapshot);
}

function hasSameMessageIdentity(
  currentMessages: UIMessage[],
  nextMessages: UIMessage[]
): boolean {
  return (
    currentMessages.length === nextMessages.length &&
    currentMessages.every(
      (message, index) =>
        message.id === nextMessages[index]?.id &&
        message.role === nextMessages[index]?.role
    )
  );
}

export function useAgentSessionChat({
  actorId,
  queryClient,
  sessionId,
  snapshot,
}: UseAgentSessionChatInput) {
  const initialMessages = initialMessagesForSession({
    cachedMessages: getCachedMessages(sessionId),
    snapshot,
  });
  const [liveTurnActive, setLiveTurnActive] = useState(() =>
    isTurnActive(snapshot)
  );
  const appliedVersionRef = useRef(snapshot.version);
  const messagesRef = useRef<UIMessage[]>(initialMessages);
  const setMessagesRef = useRef<SetMessages | undefined>(undefined);
  const terminalResyncTimerRef = useRef<number | undefined>(undefined);
  const runGenerationRef = useRef(0);
  const streamOffsetRef = useRef<string | undefined>(
    streamOffsetForLiveSubscribe(snapshot)
  );

  const clearTerminalResync = useCallback((): void => {
    if (terminalResyncTimerRef.current === undefined) {
      return;
    }
    window.clearTimeout(terminalResyncTimerRef.current);
    terminalResyncTimerRef.current = undefined;
  }, []);

  const applySnapshot = useCallback(
    (nextSnapshot: GetAgentSessionSnapshotResponse): void => {
      updateOffsetFromSnapshot(streamOffsetRef, nextSnapshot);
      setLiveTurnActive(isTurnActive(nextSnapshot));
      const nextMessages = messagesFromSnapshot(nextSnapshot);
      if (
        nextSnapshot.version === appliedVersionRef.current &&
        hasSameMessageIdentity(messagesRef.current, nextMessages)
      ) {
        return;
      }

      appliedVersionRef.current = nextSnapshot.version;
      setMessagesRef.current?.(nextMessages);
      setCachedMessages(sessionId, nextMessages);
    },
    [sessionId]
  );

  const refetchSnapshot =
    useCallback(async (): Promise<GetAgentSessionSnapshotResponse> => {
      const latestSnapshot = await queryClient.fetchQuery(
        orpc.getAgentSessionSnapshot.queryOptions({ input: { sessionId } })
      );
      applySnapshot(latestSnapshot);
      return latestSnapshot;
    }, [applySnapshot, queryClient, sessionId]);

  const connection = useMemo(
    () =>
      orpcAgUiConnection({
        onEvent: (_chunk, meta) => updateOffsetCache(streamOffsetRef, meta),
        subscribe: (signal) =>
          client.subscribeAgentSessionStream(
            { sessionId, offset: streamOffsetRef.current },
            { signal }
          ),
        send: async (messages, _data, signal) => {
          const latest = latestUserMessage(messages as UIMessage[]);
          if (!latest) {
            return;
          }
          runGenerationRef.current += 1;
          clearTerminalResync();
          setLiveTurnActive(true);
          await client.sendAgentSessionMessage(
            {
              kind: "user",
              sessionId,
              actorId,
              content: extractMessageText(latest),
              messageId: latest.id,
            },
            { signal }
          );
        },
        retryOptions: {
          initialDelay: 500,
          maxDelay: 10_000,
          multiplier: 2,
        },
        onBeforeRetry: async () => {
          await refetchSnapshot();
        },
      }),
    [actorId, clearTerminalResync, refetchSnapshot, sessionId]
  );

  const chat = useChat({
    id: sessionId,
    connection,
    live: true,
    body: { actorId },
    initialMessages,
    onChunk: (chunk: StreamChunk) => {
      if (chunk.type === "RUN_STARTED" || isTurnStatusChunk(chunk, "started")) {
        runGenerationRef.current += 1;
        clearTerminalResync();
        setLiveTurnActive(true);
        return;
      }
      if (chunk.type === "RUN_ERROR" || isTurnStatusChunk(chunk, "finished")) {
        setLiveTurnActive(false);
        if (terminalResyncTimerRef.current === undefined) {
          const generation = runGenerationRef.current;
          terminalResyncTimerRef.current = window.setTimeout(async () => {
            terminalResyncTimerRef.current = undefined;
            if (generation !== runGenerationRef.current) {
              return;
            }
            try {
              await refetchSnapshot();
            } catch (err) {
              console.warn("[agent-session] terminal resync failed", err);
            }
          }, TERMINAL_RESYNC_DELAY_MS);
        }
      }
    },
  });
  setMessagesRef.current = chat.setMessages;

  useEffect(() => {
    applySnapshot(snapshot);
  }, [applySnapshot, snapshot]);

  useEffect(() => {
    messagesRef.current = chat.messages;
  });

  useEffect(() => {
    const controller = new AbortController();
    connection.attachSignal(controller.signal);
    return () => {
      controller.abort();
      clearTerminalResync();
      if (messagesRef.current.length > 0) {
        setCachedMessages(sessionId, messagesRef.current);
      }
    };
  }, [clearTerminalResync, connection, sessionId]);

  return {
    error: chat.error?.message ?? null,
    isSending: chat.isLoading,
    messages: chat.messages,
    sendMessage: chat.sendMessage,
    status: chat.connectionStatus,
    turnActive: liveTurnActive,
  };
}
