import { createEndpointHandler } from "@restatedev/restate-sdk/fetch";

import { agentSession } from "./services/agent-session";
import { greeter } from "./services/greeter";

export const restateHandler = createEndpointHandler({
  services: [greeter, agentSession],
});
