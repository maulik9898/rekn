import type { SessionStatus } from "@rekn/contracts";
import { useQuery } from "@tanstack/react-query";

import { mergeByEpoch } from "./merge";
import { useSessionStatusLoader } from "./provider";
import { sessionStatusQueryKey } from "./query-key";

const STUCK_THRESHOLD_MS = 10 * 60 * 1000;

export interface SessionStatusView {
  epoch?: number;
  /** `status === "running"` in the most recent snapshot, regardless of age. */
  isRunning: boolean;
  /** Running, but the turn started long enough ago to suspect a hang. */
  isStuck: boolean;
  lastStatus?: SessionStatus["lastStatus"];
  startedAt?: number;
  status?: SessionStatus["status"];
}

export function useSessionStatus(sessionId: string): SessionStatusView {
  const loader = useSessionStatusLoader();

  const { data } = useQuery<SessionStatus | null>({
    queryKey: sessionStatusQueryKey(sessionId),
    queryFn: () => loader.load(sessionId),
    staleTime: Number.POSITIVE_INFINITY,
    // Single merge site for both `queryFn` results and `setQueryData` pushes
    // from the lifecycle stream. Guards against a stale queryFn response
    // overwriting a fresher stream event that landed mid-flight.
    structuralSharing: (oldData, newData) =>
      mergeByEpoch(
        oldData as SessionStatus | null,
        newData as SessionStatus | null
      ),
  });

  const isRunning = data?.status === "running";
  const isStuck = Boolean(
    isRunning && data && Date.now() - data.startedAt > STUCK_THRESHOLD_MS
  );

  return {
    status: data?.status,
    lastStatus: data?.lastStatus,
    epoch: data?.epoch,
    startedAt: data?.startedAt,
    isRunning,
    isStuck,
  };
}
