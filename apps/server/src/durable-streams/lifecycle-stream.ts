import { DurableStream } from "@durable-streams/client";

import {
  buildDurableStreamUrl,
  durableStreamHeaders,
  ensureStream,
  STREAM_BACKOFF,
} from "./transport";

const LIFECYCLE_STREAM_TTL_SECONDS = "3600";

export const buildLifecycleStreamPath = (actorId: string): string =>
  `lifecycle/${actorId}`;

/**
 * `batching: false` because each lifecycle write is one event in its own
 * `ctx.run` — producer envelope would silently lose data here (issue 004).
 * Idempotency comes from a deterministic txid + upsert in the event payload.
 */
const lifecycleHandle = (actorId: string): DurableStream =>
  new DurableStream({
    url: buildDurableStreamUrl(buildLifecycleStreamPath(actorId)),
    contentType: "application/json",
    headers: {
      ...durableStreamHeaders(),
      "Stream-TTL": LIFECYCLE_STREAM_TTL_SECONDS,
    },
    batching: false,
    backoffOptions: STREAM_BACKOFF,
  });

export const ensureLifecycleStream = (actorId: string): Promise<void> =>
  ensureStream(lifecycleHandle(actorId));

export const appendLifecycleEvent = ({
  actorId,
  event,
}: {
  actorId: string;
  event: unknown;
}): Promise<void> => lifecycleHandle(actorId).append(JSON.stringify(event));
