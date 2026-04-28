import { getEventMeta } from "@orpc/client";
import type { LifecycleStreamEvent, SessionStatus } from "@rekn/contracts";

import { isRestateIdlePullTimeout } from "@/lib/restate-stream-errors";

export interface ORPCLifecycleSubscribeOptions {
  onBeforeRetry?: () => Promise<void> | void;
  onStatus: (status: SessionStatus) => void;
  signal: AbortSignal;
  subscribe: (
    offset: string | undefined,
    signal?: AbortSignal
  ) =>
    | AsyncIterable<LifecycleStreamEvent>
    | Promise<AsyncIterable<LifecycleStreamEvent>>;
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let timeout: number;
    const onAbort = () => {
      window.clearTimeout(timeout);
      resolve();
    };
    timeout = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function applyEvent(
  event: LifecycleStreamEvent,
  onStatus: (status: SessionStatus) => void
): void {
  if (event.type === "session" && event.headers.operation === "upsert") {
    onStatus(event.value);
  }
}

async function consumeLifecycleEvents({
  events,
  onStatus,
  onEventId,
  signal,
}: {
  events: AsyncIterable<LifecycleStreamEvent>;
  onEventId: (id: string) => void;
  onStatus: (status: SessionStatus) => void;
  signal: AbortSignal;
}): Promise<void> {
  for await (const event of events) {
    if (signal.aborted) {
      return;
    }
    const id = getEventMeta(event)?.id;
    if (id) {
      onEventId(id);
    }
    applyEvent(event, onStatus);
  }
}

async function runLifecycleSubscription({
  onBeforeRetry,
  onStatus,
  signal,
  subscribe,
}: ORPCLifecycleSubscribeOptions): Promise<void> {
  let attempt = 0;
  let offset: string | undefined;

  while (!signal.aborted) {
    try {
      const events = await subscribe(offset, signal);
      await consumeLifecycleEvents({
        events,
        onEventId: (id) => {
          offset = id;
        },
        onStatus,
        signal,
      });
      attempt = 0;
    } catch (err) {
      if (signal.aborted) {
        return;
      }
      if (isRestateIdlePullTimeout(err)) {
        attempt = 0;
      } else {
        console.error("[session-status] oRPC lifecycle stream failed", err);
        try {
          await onBeforeRetry?.();
        } catch (retryErr) {
          console.error(
            "[session-status] lifecycle retry resync failed",
            retryErr
          );
        }
      }
    }

    await wait(Math.min(10_000, 500 * 2 ** attempt), signal);
    attempt += 1;
  }
}

export function subscribeToORPCLifecycleStream({
  onBeforeRetry,
  onStatus,
  signal,
  subscribe,
}: ORPCLifecycleSubscribeOptions): () => void {
  const controller = new AbortController();
  const combined = AbortSignal.any([signal, controller.signal]);

  runLifecycleSubscription({
    onBeforeRetry,
    onStatus,
    signal: combined,
    subscribe,
  }).catch((err: unknown) => {
    if (!combined.aborted) {
      console.error("[session-status] oRPC lifecycle stream failed", err);
    }
  });

  return () => controller.abort();
}
