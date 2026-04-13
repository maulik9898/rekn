import { toolDefinition } from "@tanstack/ai";
import { z } from "zod";

export const RollDiceInputSchema = z.object({
  sides: z
    .number()
    .int()
    .min(2)
    .max(100)
    .default(6)
    .describe("Number of sides on each die (default 6)"),
  count: z
    .number()
    .int()
    .min(1)
    .max(20)
    .default(1)
    .describe("Number of dice to roll (default 1)"),
});

export const RollDiceOutputSchema = z.object({
  rolls: z.array(z.number()),
  total: z.number(),
});

export type RollDiceInput = z.infer<typeof RollDiceInputSchema>;
export type RollDiceOutput = z.infer<typeof RollDiceOutputSchema>;

export const rollDiceDef = toolDefinition({
  name: "rollDice" as const,
  description: "Roll one or more dice with a given number of sides.",
  inputSchema: RollDiceInputSchema,
  outputSchema: RollDiceOutputSchema,
});
