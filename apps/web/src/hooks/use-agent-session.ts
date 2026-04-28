import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { useAgentSessionChat } from "@/hooks/use-agent-session-chat";
import { getOrCreateActorId } from "@/lib/actor-id";
import { getCachedMessages } from "@/lib/session-cache";
import { orpc } from "@/utils/orpc";

export function useAgentSession(sessionId: string) {
  const actorId = useMemo(getOrCreateActorId, []);
  const queryClient = useQueryClient();
  const cachedMessages = getCachedMessages(sessionId);
  const snapshot = useSuspenseQuery({
    ...orpc.getAgentSessionSnapshot.queryOptions({ input: { sessionId } }),
    initialData:
      cachedMessages && cachedMessages.length > 0
        ? {
            activeRun: undefined,
            messages: cachedMessages,
            sessionId,
            status: null,
            streamOffset: undefined,
            version: 0,
          }
        : undefined,
    staleTime: 0,
  });
  const chat = useAgentSessionChat({
    actorId,
    queryClient,
    sessionId,
    snapshot: snapshot.data,
  });

  return {
    actorId,
    ...chat,
  };
}

export type AgentSessionState = ReturnType<typeof useAgentSession>;
