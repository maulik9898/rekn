import type { UIMessage } from "@tanstack/ai";
import { z } from "zod";

import { ActorIdSchema } from "./lifecycle";

export const AgentSessionIdSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-zA-Z0-9_-]+$/);

export const GetAgentSessionHistoryInputSchema = z.object({
  sessionId: AgentSessionIdSchema,
});

export const GetAgentSessionHistoryResponseSchema = z.object({
  sessionId: AgentSessionIdSchema,
  messages: z.array(z.custom<UIMessage>()),
});

export type GetAgentSessionHistoryInput = z.infer<
  typeof GetAgentSessionHistoryInputSchema
>;
export type GetAgentSessionHistoryResponse = z.infer<
  typeof GetAgentSessionHistoryResponseSchema
>;

export const SubagentResultInputSchema = z.object({
  agentId: AgentSessionIdSchema,
  task: z.string().max(2000),
});

export const SendAgentSessionMessageInputSchema = z.object({
  sessionId: AgentSessionIdSchema,
  messageId: z.string().min(1).optional(),
  // Required on every message so subagent spawns can't silently drop it.
  // The VO enforces sticky semantics (first write wins).
  actorId: ActorIdSchema,
  content: z.string().trim().min(1),
  // Set when an async subagent posts its result back to its parent session.
  parentSessionId: AgentSessionIdSchema.optional(),
  subagentTask: z.string().max(2000).optional(),
  // Present on the child→parent post so the parent renders a result card
  // rather than a user message bubble.
  subagentResult: SubagentResultInputSchema.optional(),
});

export const SendAgentSessionMessageResponseSchema = z.object({
  accepted: z.literal(true),
  sessionId: AgentSessionIdSchema,
});

export type SendAgentSessionMessageInput = z.infer<
  typeof SendAgentSessionMessageInputSchema
>;
export type SendAgentSessionMessageResponse = z.infer<
  typeof SendAgentSessionMessageResponseSchema
>;
