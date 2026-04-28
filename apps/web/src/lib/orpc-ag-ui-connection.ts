import { type EventMeta, getEventMeta } from "@orpc/client";
import type { ModelMessage, StreamChunk, UIMessage } from "@tanstack/ai";
import type { ConnectionAdapter } from "@tanstack/ai-react";

import { isRestateIdlePullTimeout } from "./restate-stream-errors";

type SendMessages = UIMessage[] | ModelMessage[];

export interface ORPCAGUIRetryOptions {
  initialDelay: number;
  maxDelay: number;
  multiplier: number;
}

export interface ORPCAGUIConnectionOptions {
  onBeforeRetry?: () => Promise<void>;
  onEvent?: (chunk: StreamChunk, meta: EventMeta | undefined) => void;
  retryOptions?: ORPCAGUIRetryOptions;
  send: (
    messages: SendMessages,
    data?: Record<string, unknown>,
    abortSignal?: AbortSignal
  ) => Promise<void>;
  subscribe: (
    abortSignal?: AbortSignal
  ) => AsyncIterable<StreamChunk> | Promise<AsyncIterable<StreamChunk>>;
}

export type ORPCAGUIConnection = ConnectionAdapter & {
  attachSignal: (signal: AbortSignal) => void;
};

function composeSignals(
  signals: (AbortSignal | undefined)[]
): AbortSignal | undefined {
  const valid = signals.filter((s): s is AbortSignal => s !== undefined);
  if (valid.length === 0) {
    return;
  }
  if (valid.length === 1) {
    return valid[0];
  }
  return AbortSignal.any(valid);
}

function retryDelay(
  options: ORPCAGUIRetryOptions | undefined,
  attempt: number
): number {
  const config = options ?? {
    initialDelay: 500,
    maxDelay: 10_000,
    multiplier: 2,
  };
  return Math.min(
    config.maxDelay,
    config.initialDelay * config.multiplier ** attempt
  );
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let timeout: number;
    const onAbort = () => {
      window.clearTimeout(timeout);
      resolve();
    };
    timeout = window.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function* subscribeWithRetry({
  abortSignal,
  options,
}: {
  abortSignal: AbortSignal | undefined;
  options: ORPCAGUIConnectionOptions;
}): AsyncGenerator<StreamChunk> {
  let attempt = 0;

  while (!abortSignal?.aborted) {
    try {
      const stream = await options.subscribe(abortSignal);
      for await (const chunk of stream) {
        if (abortSignal?.aborted) {
          return;
        }
        options.onEvent?.(chunk, getEventMeta(chunk));
        yield chunk;
      }
      attempt = 0;
    } catch (err) {
      if (abortSignal?.aborted) {
        return;
      }
      if (isRestateIdlePullTimeout(err)) {
        attempt = 0;
      } else {
        console.warn("[orpc-ag-ui] subscription failed; resyncing", err);
        try {
          await options.onBeforeRetry?.();
        } catch (resyncError) {
          console.warn("[orpc-ag-ui] resync before retry failed", resyncError);
        }
      }
    }

    await wait(retryDelay(options.retryOptions, attempt), abortSignal);
    attempt += 1;
  }
}

export function orpcAgUiConnection(
  options: ORPCAGUIConnectionOptions
): ORPCAGUIConnection {
  let externalSignal: AbortSignal | undefined;

  return {
    attachSignal(signal) {
      externalSignal = signal;
    },

    subscribe(abortSignal) {
      return subscribeWithRetry({
        abortSignal: composeSignals([abortSignal, externalSignal]),
        options,
      });
    },

    async send(messages, data, abortSignal) {
      await options.send(
        messages,
        data,
        composeSignals([abortSignal, externalSignal])
      );
    },
  };
}
