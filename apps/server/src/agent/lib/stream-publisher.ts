import { IdempotentProducer } from "@durable-streams/client";
import {
  sanitizeChunkForStorage,
  type TanStackChunk,
} from "@durable-streams/tanstack-ai-transport";

import { sessionStreamHandle } from "../../durable-streams/session-stream";

/** AG-UI types where we flush so clients see complete blocks promptly. */
const FLUSH_BOUNDARIES = new Set([
  "RUN_STARTED",
  "RUN_FINISHED",
  "TEXT_MESSAGE_END",
  "TOOL_CALL_END",
  "STEP_FINISHED",
  "CUSTOM",
]);

export function createChunkPublisher(sessionId: string, turnEpoch: number) {
  let error: Error | null = null;
  const producer = new IdempotentProducer(
    sessionStreamHandle(sessionId),
    sessionId,
    {
      epoch: turnEpoch,
      autoClaim: true,
      onError: (err) => {
        error ??= err;
      },
    }
  );

  // append() is fire-and-forget; producer.flush() doesn't propagate worker
  // errors. Latch + rethrow on flush so callers can observe write failures.
  const flush = async (): Promise<void> => {
    await producer.flush();
    if (error) {
      throw error;
    }
  };

  return {
    push: async (chunk: TanStackChunk): Promise<void> => {
      producer.append(JSON.stringify(sanitizeChunkForStorage(chunk)));
      if (FLUSH_BOUNDARIES.has(chunk.type)) {
        await flush();
      }
    },
    flush,
    detach: (): Promise<void> => producer.detach(),
  };
}
