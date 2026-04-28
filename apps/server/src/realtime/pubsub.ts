import { withEventMeta } from "@orpc/server";
import type { PubsubApiV1 } from "@restatedev/pubsub-client";
import {
  HttpCallError,
  type Ingress,
  rpc,
} from "@restatedev/restate-sdk-clients";

import { REALTIME_PUBSUB } from "./topics";

const PULL_RETRY_DELAY_MS = 100;

function parseOffset(offset: string | undefined): number | undefined {
  if (offset === undefined) {
    return;
  }
  const parsed = Number.parseInt(offset, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return;
  }
  return parsed;
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let timeout: ReturnType<typeof setTimeout>;
    const onAbort = () => {
      clearTimeout(timeout);
      resolve();
    };
    timeout = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function isOffsetBeforeHeadError(error: unknown): boolean {
  return (
    error instanceof Error && error.message.includes("lower than the head")
  );
}

export async function* pullRealtimeTopic<T extends object>({
  offset,
  restate,
  signal,
  topic,
}: {
  offset?: string;
  restate: Ingress;
  signal?: AbortSignal;
  topic: string;
}): AsyncGenerator<T> {
  let nextOffset = parseOffset(offset);
  const client = restate.objectClient<PubsubApiV1>(REALTIME_PUBSUB, topic);

  while (!signal?.aborted) {
    try {
      const response = await client.pull(
        { offset: nextOffset },
        rpc.opts({ signal })
      );
      const messages = response.messages as T[];
      const firstOffset = response.nextOffset - messages.length;

      for (const [index, message] of messages.entries()) {
        if (signal?.aborted) {
          return;
        }
        const eventOffset = firstOffset + index + 1;
        nextOffset = eventOffset;
        yield withEventMeta(message, { id: eventOffset.toString() });
      }

      nextOffset = response.nextOffset;
    } catch (error) {
      if (signal?.aborted) {
        return;
      }
      if (error instanceof HttpCallError && error.status === 408) {
        await wait(PULL_RETRY_DELAY_MS, signal);
        continue;
      }
      if (isOffsetBeforeHeadError(error)) {
        nextOffset = undefined;
        await wait(PULL_RETRY_DELAY_MS, signal);
        continue;
      }
      throw error;
    }
  }
}
