import type { SessionStatus } from "@rekn/contracts";

/**
 * Resolve a session-status cache entry against a newer candidate using the
 * monotonic `epoch` field as the tie-breaker. Both the RPC response and the
 * lifecycle stream push flow through this helper so that out-of-order arrivals
 * never downgrade the cache to a stale snapshot.
 *
 * When the incoming snapshot is semantically equal to the existing one,
 * returns `existing` so React Query's `structuralSharing` can suppress the
 * notify and avoid re-rendering all consumers of the query.
 */
export function mergeByEpoch(
  existing: SessionStatus | null | undefined,
  incoming: SessionStatus | null | undefined
): SessionStatus | null {
  if (!incoming) {
    return existing ?? null;
  }
  if (!existing) {
    return incoming;
  }
  if (incoming.epoch < existing.epoch) {
    return existing;
  }
  if (
    incoming.epoch === existing.epoch &&
    incoming.status === existing.status &&
    incoming.startedAt === existing.startedAt &&
    incoming.lastStatus === existing.lastStatus
  ) {
    return existing;
  }
  return incoming;
}
