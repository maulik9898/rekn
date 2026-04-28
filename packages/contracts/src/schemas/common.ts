import { z } from "zod";

export const HealthCheckResponseSchema = z.literal("OK");

export const StreamOffsetSchema = z.string().min(1);

export const PrivateDataResponseSchema = z.object({
  message: z.string(),
  user: z
    .object({
      id: z.string(),
      name: z.string(),
      email: z.string(),
      image: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
});
