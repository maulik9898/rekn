import { z } from "zod";

import { StreamOffsetSchema } from "./common";

export const SessionStatusSchema = z.object({
  id: z.string(),
  status: z.enum(["running", "idle", "error"]),
  epoch: z.number().int().nonnegative(),
  startedAt: z.number().int().nonnegative(),
  lastStatus: z.enum(["ok", "error", "cancelled"]).optional(),
});
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

export const ActorIdSchema = z.string().min(1).max(120);

export const LifecycleStreamInputSchema = z.object({
  actorId: ActorIdSchema,
  offset: StreamOffsetSchema.optional(),
});
export type LifecycleStreamInput = z.infer<typeof LifecycleStreamInputSchema>;

export const LifecycleStreamEventSchema = z.object({
  headers: z.object({
    txid: z.string(),
    operation: z.literal("upsert"),
  }),
  key: z.string(),
  type: z.literal("session"),
  value: SessionStatusSchema,
});
export type LifecycleStreamEvent = z.infer<typeof LifecycleStreamEventSchema>;

export function createSessionLifecycleEvent({
  status,
  txid,
}: {
  status: SessionStatus;
  txid: string;
}): LifecycleStreamEvent {
  return {
    headers: { operation: "upsert", txid },
    key: status.id,
    type: "session",
    value: status,
  };
}

export const GetSessionStatusesInputSchema = z.object({
  sessionIds: z.array(z.string().min(1)).min(1),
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
