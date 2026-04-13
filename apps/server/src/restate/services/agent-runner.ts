import { anthropic } from "@ai-sdk/anthropic";
import * as restate from "@restatedev/restate-sdk";
import { generateText, wrapLanguageModel } from "ai";
import {
  createWeatherTools,
  WEATHER_AGENT_SYSTEM_PROMPT,
} from "../../ai/agents/weather";
import { durableStreamCalls } from "../../ai/middleware";

export const agentRunner = restate.service({
  name: "AgentRunner",
  handlers: {
    runWeatherAgent: async (
      ctx: restate.Context,
      input: { prompt: string }
    ): Promise<{ text: string }> => {
      const model = wrapLanguageModel({
        model: anthropic("claude-sonnet-4-5"),
        middleware: durableStreamCalls(ctx),
      });

      const tools = createWeatherTools({
        runEffect: async (name, fn) => ctx.run(name, async () => fn()),
      });

      const result = await generateText({
        model,
        system: WEATHER_AGENT_SYSTEM_PROMPT,
        prompt: input.prompt,
        tools,
      });

      return { text: result.text };
    },
  },
});

export type AgentRunner = typeof agentRunner;
