import { toolDefinition } from "@tanstack/ai";
import { z } from "zod";

export const UnitConvertInputSchema = z.object({
  value: z.number().describe("The numeric value to convert"),
  from: z.string().describe('Source unit, e.g. "km", "lb", "celsius", "usd"'),
  to: z
    .string()
    .describe('Target unit, e.g. "miles", "kg", "fahrenheit", "eur"'),
});

export const UnitConvertOutputSchema = z.object({
  value: z.number(),
  from: z.string(),
  to: z.string(),
  result: z.number(),
});

export type UnitConvertInput = z.infer<typeof UnitConvertInputSchema>;
export type UnitConvertOutput = z.infer<typeof UnitConvertOutputSchema>;

export const unitConvertDef = toolDefinition({
  name: "unitConvert" as const,
  description:
    "Convert a value between units (length, weight, temperature, currency).",
  inputSchema: UnitConvertInputSchema,
  outputSchema: UnitConvertOutputSchema,
});
