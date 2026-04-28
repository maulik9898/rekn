import type { StreamChunk, UIMessage } from "@tanstack/ai";
import { z } from "zod";

import { StreamOffsetSchema } from "./common";
import { ActorIdSchema, SessionStatusSchema } from "./lifecycle";
import { SandboxConfigSchema } from "./sandbox";

export const AgentSessionIdSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-zA-Z0-9_-]+$/);

export const AgentSessionActiveRunStatusSchema = z.enum([
  "starting",
  "running",
  "waiting",
  "finishing",
  "failed",
  "cancelled",
]);
export type AgentSessionActiveRunStatus = z.infer<
  typeof AgentSessionActiveRunStatusSchema
>;

export const AgentSessionActiveRunSchema = z.object({
  draftMessages: z.array(z.custom<UIMessage>()),
  draftOffset: StreamOffsetSchema.optional(),
  epoch: z.number().int().nonnegative(),
  error: z
    .object({
      code: z.string().optional(),
      message: z.string(),
    })
    .optional(),
  runId: z.string().min(1),
  status: AgentSessionActiveRunStatusSchema,
  updatedAt: z.number().int().nonnegative(),
});
export type AgentSessionActiveRun = z.infer<typeof AgentSessionActiveRunSchema>;

export const GetAgentSessionSnapshotInputSchema = z.object({
  sessionId: AgentSessionIdSchema,
});

export const GetAgentSessionSnapshotResponseSchema = z.object({
  activeRun: AgentSessionActiveRunSchema.optional(),
  messages: z.array(z.custom<UIMessage>()),
  sessionId: AgentSessionIdSchema,
  status: SessionStatusSchema.nullable(),
  streamOffset: StreamOffsetSchema.optional(),
  version: z.number().int().nonnegative(),
});

export type GetAgentSessionSnapshotInput = z.infer<
  typeof GetAgentSessionSnapshotInputSchema
>;
export type GetAgentSessionSnapshotResponse = z.infer<
  typeof GetAgentSessionSnapshotResponseSchema
>;

export const AgentSessionStreamInputSchema = z.object({
  sessionId: AgentSessionIdSchema,
  offset: StreamOffsetSchema.optional(),
});

export const AgentSessionStreamChunkSchema = z.custom<StreamChunk>();

export type AgentSessionStreamInput = z.infer<
  typeof AgentSessionStreamInputSchema
>;

const BaseMessageSchema = z.object({
  sessionId: AgentSessionIdSchema,
  actorId: ActorIdSchema,
  sandboxId: AgentSessionIdSchema.optional(),
  messageId: z.string().min(1),
  content: z.string().trim().min(1),
});

export const UserMessageInputSchema = BaseMessageSchema.extend({
  kind: z.literal("user"),
  parentSessionId: AgentSessionIdSchema.optional(),
});
export type UserMessageInput = z.infer<typeof UserMessageInputSchema>;

export const SubagentResultMessageInputSchema = BaseMessageSchema.extend({
  kind: z.literal("subagentResult"),
  agentId: AgentSessionIdSchema,
  task: z.string(),
});
export type SubagentResultMessageInput = z.infer<
  typeof SubagentResultMessageInputSchema
>;

export const SendAgentSessionMessageInputSchema = z.discriminatedUnion("kind", [
  UserMessageInputSchema,
  SubagentResultMessageInputSchema,
]);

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

const FirstMessageTextPartSchema = z
  .object({
    type: z.literal("text"),
    content: z.string().trim().min(1),
  })
  .passthrough();

const FirstMessageSchema = z
  .object({
    id: z.string().min(1),
    role: z.literal("user"),
    parts: z.array(FirstMessageTextPartSchema).min(1),
  })
  .passthrough();

export const CreateAgentSessionInputSchema = z
  .object({
    actorId: ActorIdSchema,
    firstMessage: FirstMessageSchema,
    sandboxId: AgentSessionIdSchema.optional(),
    sandboxConfig: SandboxConfigSchema.optional(),
  })
  .refine((v) => (v.sandboxId != null) !== (v.sandboxConfig != null), {
    message:
      "Provide exactly one of sandboxId (to attach) or sandboxConfig (to create).",
  });

export const CreateAgentSessionResponseSchema = z.object({
  sessionId: AgentSessionIdSchema,
  sandboxId: AgentSessionIdSchema,
});

export type CreateAgentSessionInput = z.infer<
  typeof CreateAgentSessionInputSchema
>;
export type CreateAgentSessionResponse = z.infer<
  typeof CreateAgentSessionResponseSchema
>;
