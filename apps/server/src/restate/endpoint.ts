import { createEndpointHandler } from "@restatedev/restate-sdk/fetch";

import { agentSession } from "./services/agent-session";
import { realtimePubsub } from "./services/realtime-pubsub";
import { sandbox } from "./services/sandbox";

export const restateHandler = createEndpointHandler({
  services: [agentSession, sandbox, realtimePubsub],
});
