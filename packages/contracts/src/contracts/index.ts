import { eventIterator, oc } from "@orpc/contract";

import {
  AgentSessionStreamChunkSchema,
  AgentSessionStreamInputSchema,
  CreateAgentSessionInputSchema,
  CreateAgentSessionResponseSchema,
  GetAgentSessionSnapshotInputSchema,
  GetAgentSessionSnapshotResponseSchema,
  GetSessionStatusesInputSchema,
  GetSessionStatusesResponseSchema,
  HealthCheckResponseSchema,
  LifecycleStreamEventSchema,
  LifecycleStreamInputSchema,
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
  getAgentSessionSnapshot: oc
    .route({
      method: "GET",
      path: "/agent-sessions/{sessionId}/snapshot",
      tags: ["Agents"],
      summary:
        "Get the authoritative committed messages plus any active in-progress draft for an agent session.",
    })
    .input(GetAgentSessionSnapshotInputSchema)
    .output(GetAgentSessionSnapshotResponseSchema),
  subscribeAgentSessionStream: oc
    .route({
      method: "GET",
      path: "/agent-sessions/{sessionId}/stream-orpc",
      tags: ["Agents"],
      summary:
        "Subscribe to an agent session's raw AG-UI stream through an oRPC event iterator.",
    })
    .input(AgentSessionStreamInputSchema)
    .output(eventIterator(AgentSessionStreamChunkSchema)),
  createAgentSession: oc
    .route({
      method: "POST",
      path: "/agent-sessions",
      tags: ["Agents"],
      summary:
        "Create a new agent session. Either attaches to an existing sandbox by id or creates a fresh sandbox from config. Queues the first message and returns sessionId + sandboxId.",
    })
    .input(CreateAgentSessionInputSchema)
    .output(CreateAgentSessionResponseSchema),
  sendAgentSessionMessage: oc
    .route({
      method: "POST",
      path: "/agent-sessions/messages",
      tags: ["Agents"],
      summary: "Send a message to an existing agent session",
    })
    .input(SendAgentSessionMessageInputSchema)
    .output(SendAgentSessionMessageResponseSchema),
  subscribeLifecycleStream: oc
    .route({
      method: "GET",
      path: "/actors/{actorId}/lifecycle-stream-orpc",
      tags: ["Agents"],
      summary:
        "Subscribe to actor lifecycle events through an oRPC event iterator.",
    })
    .input(LifecycleStreamInputSchema)
    .output(eventIterator(LifecycleStreamEventSchema)),
  getSessionStatuses: oc
    .route({
      method: "POST",
      path: "/session-status/batch",
      tags: ["Agents"],
      summary: "Batch-read session status snapshots from VO state",
    })
    .input(GetSessionStatusesInputSchema)
    .output(GetSessionStatusesResponseSchema),
};

export type Contract = typeof contract;
