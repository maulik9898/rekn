import { toolDefinition } from "@tanstack/ai";
import { z } from "zod";

export const WeatherToolInputSchema = z.object({
  city: z.string(),
});

export const WeatherToolOutputSchema = z.object({
  city: z.string(),
  condition: z.string(),
  temperatureCelsius: z.number(),
});

export type WeatherToolInput = z.infer<typeof WeatherToolInputSchema>;
export type WeatherToolOutput = z.infer<typeof WeatherToolOutputSchema>;

export const getWeatherDef = toolDefinition({
  name: "getWeather" as const,
  description: "Get weather for a city.",
  inputSchema: WeatherToolInputSchema,
  outputSchema: WeatherToolOutputSchema,
});
