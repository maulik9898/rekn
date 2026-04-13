import { toolDefinition } from "@tanstack/ai";
import { z } from "zod";

export const CreateReminderInputSchema = z.object({
  title: z.string().describe("Short description of the reminder"),
  dueAt: z
    .string()
    .optional()
    .describe("When the reminder is due (ISO 8601 datetime)"),
});

export const CreateReminderOutputSchema = z.object({
  id: z.string(),
  title: z.string(),
  dueAt: z.string(),
  created: z.literal(true),
});

export type CreateReminderInput = z.infer<typeof CreateReminderInputSchema>;
export type CreateReminderOutput = z.infer<typeof CreateReminderOutputSchema>;

export const createReminderDef = toolDefinition({
  name: "createReminder" as const,
  description: "Create a reminder with a title and optional due date.",
  inputSchema: CreateReminderInputSchema,
  outputSchema: CreateReminderOutputSchema,
});
