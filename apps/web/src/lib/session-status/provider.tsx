import type { SessionStatus } from "@rekn/contracts";
import { env } from "@rekn/env/web";
import {
  type QueryClient,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { createContext, type ReactNode, use, useEffect, useMemo } from "react";

import { client, orpc } from "@/utils/orpc";

import { subscribeToLifecycleStream } from "./lifecycle-stream";
import { SessionStatusLoader } from "./loader";
import { sessionStatusQueryKey } from "./query-key";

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
  // Idempotently create the per-actor stream before we subscribe. Without this
  // the first SSE connect can race the first turn's emit and 404.
  useSuspenseQuery({
    ...orpc.ensureLifecycleStream.queryOptions({ input: { actorId } }),
    staleTime: Number.POSITIVE_INFINITY,
  });

  const loader = useMemo(() => new SessionStatusLoader(client), []);
  const queryClient = useQueryClient();

  useEffect(() => {
    const controller = new AbortController();
    const url = buildLifecycleUrl(actorId);
    let dispose: (() => void) | null = null;

    subscribeToLifecycleStream({
      url,
      signal: controller.signal,
      onStatus: (status) => applyStatus(queryClient, status),
    })
      .then((cleanup) => {
        if (controller.signal.aborted) {
          cleanup();
        } else {
          dispose = cleanup;
        }
      })
      .catch(() => {
        // subscribeToLifecycleStream already logs non-abort failures.
      });

    return () => {
      controller.abort();
      dispose?.();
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

function buildLifecycleUrl(actorId: string): string {
  return new URL(
    `api/actors/${encodeURIComponent(actorId)}/lifecycle-stream`,
    env.VITE_SERVER_URL.endsWith("/")
      ? env.VITE_SERVER_URL
      : `${env.VITE_SERVER_URL}/`
  ).toString();
}
