import { DurableStream } from "@durable-streams/client";

import {
  buildDurableStreamUrl,
  durableStreamHeaders,
  ensureStream,
  STREAM_BACKOFF,
} from "./transport";

export const buildSessionStreamPath = (sessionId: string): string =>
  `sessions/${sessionId}`;

/** Cold handle — no IO. Caller must ensureSessionStream first. */
export const sessionStreamHandle = (sessionId: string): DurableStream =>
  new DurableStream({
    url: buildDurableStreamUrl(buildSessionStreamPath(sessionId)),
    contentType: "application/json",
    headers: durableStreamHeaders(),
    backoffOptions: STREAM_BACKOFF,
  });

export const ensureSessionStream = (sessionId: string): Promise<void> =>
  ensureStream(sessionStreamHandle(sessionId));
