import type { UIMessage } from "@tanstack/ai";
import { z } from "zod";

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

export const SendAgentSessionMessageInputSchema = z.object({
  sessionId: AgentSessionIdSchema,
  messageId: z.string().min(1).optional(),
  actorId: z.string().min(1).max(120).optional(),
  content: z.string().trim().min(1).max(8000),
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
