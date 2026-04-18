import type { TanStackChunk } from "@durable-streams/tanstack-ai-transport";

import { appendSessionChunkBatch } from "../../durable-streams/session-stream";

/**
 * AG-UI event types that represent natural streaming boundaries.
 * Flushing at these points ensures clients see complete text blocks
 * and tool calls without waiting for the entire turn to finish.
 */
export const FLUSH_EVENT_TYPES = new Set([
  "RUN_STARTED",
  "RUN_FINISHED",
  "TEXT_MESSAGE_END",
  "TOOL_CALL_END",
  "STEP_FINISHED",
  "CUSTOM",
]);

export function createChunkPublisher(
  sessionId: string,
  producerId: string,
  producerEpoch: number
) {
  let seq = 0;
  let buffer: TanStackChunk[] = [];

  const flush = async () => {
    if (buffer.length === 0) {
      return;
    }
    const batch = buffer;
    buffer = [];
    await appendSessionChunkBatch({
      sessionId,
      chunks: batch,
      producerId,
      producerEpoch,
      producerSeq: seq++,
    });
  };

  return {
    push(chunk: TanStackChunk) {
      buffer.push(chunk);
    },
    flush,
    async pushAndMaybeFlush(chunk: TanStackChunk) {
      buffer.push(chunk);
      if (FLUSH_EVENT_TYPES.has(chunk.type)) {
        await flush();
      }
    },
  };
}
