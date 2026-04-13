import { tool } from "ai";
import { z } from "zod";

import type { AgentRuntime } from "../runtime";

export const WEATHER_AGENT_SYSTEM_PROMPT = "You are a personal assistant";

/**
 * Create weather tools with execute functions wired to the durable runtime.
 * Each execute runs inside ctx.run() for exactly-once, crash-safe execution.
 */
export function createWeatherTools(runtime: AgentRuntime) {
  return {
    getWeather: tool({
      description: "Get weather for a city.",
      inputSchema: z.object({
        city: z.string(),
      }),
      execute: ({ city }, options) =>
        runtime.runEffect(`tool:getWeather:${options.toolCallId}`, () => ({
          city,
          condition: "sunny" as const,
          temperatureCelsius: 24,
        })),
    }),
  };
}
