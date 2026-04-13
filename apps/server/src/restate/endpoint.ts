import { createEndpointHandler } from "@restatedev/restate-sdk/fetch";

import { agentRunner } from "./services/agent-runner";
import { agentSession } from "./services/agent-session";
import { greeter } from "./services/greeter";

export const restateHandler = createEndpointHandler({
  services: [greeter, agentRunner, agentSession],
});
