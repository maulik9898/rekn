import { createPubsubPublisher } from "@restatedev/pubsub";
import type * as restate from "@restatedev/restate-sdk";
import type { StreamChunk } from "@tanstack/ai";

import { agentSessionTopic, REALTIME_PUBSUB } from "../../realtime/topics";

const publishRealtime = createPubsubPublisher(REALTIME_PUBSUB.name);

export function createChunkPublisher(
  ctx: restate.ObjectContext<restate.TypedState>,
  sessionId: string,
  startingOffset = 0,
  onOffset?: (offset: number) => void
) {
  let offset = startingOffset;
  const topic = agentSessionTopic(sessionId);

  return {
    push: (chunk: StreamChunk): number => {
      publishRealtime(ctx, topic, chunk);
      offset += 1;
      onOffset?.(offset);
      return offset;
    },
  };
}
