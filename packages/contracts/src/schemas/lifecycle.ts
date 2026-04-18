import { createStateSchema } from "@durable-streams/state";
import { z } from "zod";

export const SessionStatusSchema = z.object({
  id: z.string(),
  status: z.enum(["running", "idle", "error"]),
  epoch: z.number().int().nonnegative(),
  startedAt: z.number().int().nonnegative(),
  lastStatus: z.enum(["ok", "error", "cancelled"]).optional(),
});
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

export const lifecycleSchema = createStateSchema({
  sessions: {
    schema: SessionStatusSchema,
    type: "session",
    primaryKey: "id",
  },
});

export const ActorIdSchema = z.string().min(1).max(120);

export const EnsureLifecycleStreamInputSchema = z.object({
  actorId: ActorIdSchema,
});
export type EnsureLifecycleStreamInput = z.infer<
  typeof EnsureLifecycleStreamInputSchema
>;

export const EnsureLifecycleStreamResponseSchema = z.object({
  ok: z.literal(true),
});
export type EnsureLifecycleStreamResponse = z.infer<
  typeof EnsureLifecycleStreamResponseSchema
>;

const SESSION_STATUS_BATCH_LIMIT = 100;

export const GetSessionStatusesInputSchema = z.object({
  sessionIds: z.array(z.string().min(1)).min(1).max(SESSION_STATUS_BATCH_LIMIT),
});
export type GetSessionStatusesInput = z.infer<
  typeof GetSessionStatusesInputSchema
>;

export const GetSessionStatusesResponseSchema = z.object({
  statuses: z.array(SessionStatusSchema),
});
export type GetSessionStatusesResponse = z.infer<
  typeof GetSessionStatusesResponseSchema
>;
