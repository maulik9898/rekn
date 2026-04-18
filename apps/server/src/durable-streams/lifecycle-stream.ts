import {
  appendStreamEvents,
  buildDurableStreamUrl,
  ensureStream,
} from "./session-stream";

// Per-actor lifecycle stream. Carries State Protocol change events describing
// session status transitions (running / idle / error). TTL is extended on
// every write so active users never lose their stream.
const LIFECYCLE_STREAM_TTL_SECONDS = "3600";

export function buildLifecycleStreamPath(actorId: string): string {
  return `lifecycle/${actorId}`;
}

function lifecycleStreamUrl(actorId: string): string {
  return buildDurableStreamUrl(buildLifecycleStreamPath(actorId));
}

function lifecycleHeaders(): Record<string, string> {
  return { "Stream-TTL": LIFECYCLE_STREAM_TTL_SECONDS };
}

export function ensureLifecycleStream(actorId: string): Promise<void> {
  return ensureStream(lifecycleStreamUrl(actorId), lifecycleHeaders());
}

/**
 * Lifecycle events skip the idempotent-producer envelope on purpose: the
 * durable-streams server only tracks `lastSeq` per producer in memory. After
 * a restart / TTL expiry, Restate's journal still returns the prior `ctx.run`
 * result, so the next write would fire with seq=1 against a fresh producer
 * slot and trip a `sequence_gap` 409. Since each event carries a deterministic
 * `txid` (from `ctx.rand.uuidv4()`) and uses `upsert`, duplicates are harmless.
 */
export function appendLifecycleEvent({
  actorId,
  event,
}: {
  actorId: string;
  event: unknown;
}): Promise<void> {
  return appendStreamEvents(
    lifecycleStreamUrl(actorId),
    `[${JSON.stringify(event)}]`,
    lifecycleHeaders()
  );
}
