import type { SessionStatus } from "@rekn/contracts";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, use, useEffect, useMemo } from "react";

import { client } from "@/utils/orpc";

import { SessionStatusLoader } from "./loader";
import { subscribeToORPCLifecycleStream } from "./orpc-lifecycle-stream";
import { SESSION_STATUS_QUERY_ROOT, sessionStatusQueryKey } from "./query-key";

const SessionStatusLoaderContext = createContext<SessionStatusLoader | null>(
  null
);

export function SessionStatusProvider({
  actorId,
  children,
}: {
  actorId: string;
  children: ReactNode;
}) {
  const loader = useMemo(() => new SessionStatusLoader(client), []);
  const queryClient = useQueryClient();

  useEffect(() => {
    const controller = new AbortController();
    const dispose = subscribeToORPCLifecycleStream({
      signal: controller.signal,
      subscribe: (offset, signal) =>
        client.subscribeLifecycleStream({ actorId, offset }, { signal }),
      onBeforeRetry: () =>
        queryClient.invalidateQueries({
          queryKey: [SESSION_STATUS_QUERY_ROOT],
        }),
      onStatus: (status) => applyStatus(queryClient, status),
    });
    return () => {
      controller.abort();
      dispose();
    };
  }, [actorId, queryClient]);

  return (
    <SessionStatusLoaderContext.Provider value={loader}>
      {children}
    </SessionStatusLoaderContext.Provider>
  );
}

export function useSessionStatusLoader(): SessionStatusLoader {
  const loader = use(SessionStatusLoaderContext);
  if (!loader) {
    throw new Error(
      "useSessionStatus must be used inside <SessionStatusProvider>"
    );
  }
  return loader;
}

function applyStatus(queryClient: QueryClient, incoming: SessionStatus): void {
  // `structuralSharing` on the query handles the epoch-merge, so a stale
  // incoming event returns the existing reference and skips notifying.
  queryClient.setQueryData<SessionStatus | null>(
    sessionStatusQueryKey(incoming.id),
    incoming
  );
}
