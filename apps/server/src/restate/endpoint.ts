import { createEndpointHandler } from "@restatedev/restate-sdk/fetch";

import { agentSession } from "./services/agent-session";
import { greeter } from "./services/greeter";
import { toolExecutor } from "./services/tool-executor";

export const restateHandler = createEndpointHandler({
  services: [greeter, agentSession, toolExecutor],
});
