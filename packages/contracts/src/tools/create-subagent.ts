import { toolDefinition } from "@tanstack/ai";
import { z } from "zod";

export const CreateSubagentInputSchema = z.object({
  tasks: z
    .array(
      z.object({
        task: z.string().describe("What the subagent should accomplish"),
      })
    )
    .min(1)
    .max(10)
    .describe("Array of tasks to execute — each spawns an independent agent"),
  blocking: z
    .boolean()
    .default(true)
    .describe(
      "true = wait for all results before returning, false = fire-and-forget"
    ),
});

export const CreateSubagentOutputSchema = z.object({
  agents: z.array(
    z.object({
      agentId: z.string(),
      task: z.string(),
      status: z.enum(["completed", "running"]),
      result: z.string().nullable(),
      streamUrl: z.string().nullable(),
    })
  ),
});

export type CreateSubagentInput = z.infer<typeof CreateSubagentInputSchema>;
export type CreateSubagentOutput = z.infer<typeof CreateSubagentOutputSchema>;

export const createSubagentDef = toolDefinition({
  name: "createSubagent" as const,
  description:
    "Spawn one or more subagents to work on tasks in parallel. Each subagent is a full agent with its own tools and stream. Use blocking=true when you need results before continuing, blocking=false for background work.",
  inputSchema: CreateSubagentInputSchema,
  outputSchema: CreateSubagentOutputSchema,
});
