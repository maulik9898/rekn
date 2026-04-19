import {
  type DurableStream,
  DurableStreamError,
} from "@durable-streams/client";
import { env } from "@rekn/env/server";

/** Cap lib retries so a downed streams server fails fast into Restate's retry layer. */
export const STREAM_BACKOFF = {
  initialDelay: 100,
  maxDelay: 5000,
  multiplier: 2,
  maxRetries: 5,
};

export function buildDurableStreamUrl(streamPath: string): string {
  const base = env.DURABLE_STREAMS_URL.endsWith("/")
    ? env.DURABLE_STREAMS_URL
    : `${env.DURABLE_STREAMS_URL}/`;
  return new URL(streamPath, base).toString();
}

export function durableStreamHeaders(): Record<string, string> {
  return env.DURABLE_STREAMS_TOKEN
    ? { Authorization: `Bearer ${env.DURABLE_STREAMS_TOKEN}` }
    : {};
}

/** Idempotent stream creation — treats CONFLICT_EXISTS (409) as success. */
export async function ensureStream(handle: DurableStream): Promise<void> {
  try {
    await handle.create();
  } catch (err) {
    if (err instanceof DurableStreamError && err.code === "CONFLICT_EXISTS") {
      return;
    }
    throw err;
  }
}
