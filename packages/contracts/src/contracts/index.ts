import { oc } from "@orpc/contract";

import {
  GetAgentSessionHistoryInputSchema,
  GetAgentSessionHistoryResponseSchema,
  HealthCheckResponseSchema,
  PrivateDataResponseSchema,
  protectedErrors,
  SendAgentSessionMessageInputSchema,
  SendAgentSessionMessageResponseSchema,
} from "../schemas";

export const contract = {
  healthCheck: oc
    .route({
      method: "GET",
      path: "/health",
      tags: ["System"],
      summary: "Health check",
    })
    .output(HealthCheckResponseSchema),
  privateData: oc
    .route({
      method: "GET",
      path: "/private-data",
      tags: ["User"],
      summary: "Get private user data",
    })
    .errors(protectedErrors)
    .output(PrivateDataResponseSchema),
  getAgentSessionHistory: oc
    .route({
      method: "GET",
      path: "/agent-sessions/{sessionId}/history",
      tags: ["Agents"],
      summary: "Get message history for an agent session",
    })
    .input(GetAgentSessionHistoryInputSchema)
    .output(GetAgentSessionHistoryResponseSchema),
  sendAgentSessionMessage: oc
    .route({
      method: "POST",
      path: "/agent-sessions/messages",
      tags: ["Agents"],
      summary: "Send a message to an agent session",
    })
    .input(SendAgentSessionMessageInputSchema)
    .output(SendAgentSessionMessageResponseSchema),
};

export type Contract = typeof contract;
