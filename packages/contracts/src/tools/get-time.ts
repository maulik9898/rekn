import { toolDefinition } from "@tanstack/ai";
import { z } from "zod";

export const GetTimeInputSchema = z.object({
  timezone: z
    .string()
    .describe(
      'IANA timezone identifier, e.g. "America/New_York", "Asia/Tokyo"'
    ),
});

export const GetTimeOutputSchema = z.object({
  timezone: z.string(),
  datetime: z.string(),
  unix: z.number(),
});

export type GetTimeInput = z.infer<typeof GetTimeInputSchema>;
export type GetTimeOutput = z.infer<typeof GetTimeOutputSchema>;

export const getTimeDef = toolDefinition({
  name: "getTime" as const,
  description: "Get the current date and time in a specific timezone.",
  inputSchema: GetTimeInputSchema,
  outputSchema: GetTimeOutputSchema,
});
