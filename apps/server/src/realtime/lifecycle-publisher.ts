import type { LifecycleStreamEvent } from "@rekn/contracts";
import { createPubsubPublisher } from "@restatedev/pubsub";
import type * as restate from "@restatedev/restate-sdk";

import { actorLifecycleTopic, REALTIME_PUBSUB } from "./topics";

const publishRealtime = createPubsubPublisher(REALTIME_PUBSUB.name);

export function publishLifecycleEvent(
  ctx: restate.ObjectContext<restate.TypedState>,
  actorId: string,
  event: LifecycleStreamEvent
): void {
  publishRealtime(ctx, actorLifecycleTopic(actorId), event);
}
