import * as restate from "@restatedev/restate-sdk";
import type { ServerTool } from "@tanstack/ai";
import { serverTools } from "../../agent/tools";

const toolMap = new Map<string, ServerTool>(
  serverTools.map((t) => [t.name, t])
);

/**
 * Stateless Restate service that executes a single tool by name.
 *
 * Each invocation is an independent Restate call with its own journal —
 * individually durable and retryable. When the AgentSession handler
 * dispatches multiple tool calls via `ctx.serviceClient(toolExecutor)`,
 * Restate runs them in parallel as separate invocations.
 */
export const toolExecutor = restate.service({
  name: "ToolExecutor",
  handlers: {
    execute: async (
      ctx: restate.Context,
      input: { toolName: string; args: unknown }
    ) => {
      const tool = toolMap.get(input.toolName);
      if (!tool?.execute) {
        throw new restate.TerminalError(`Unknown tool: ${input.toolName}`);
      }
      const executeFn = tool.execute;
      return await ctx.run(`exec:${input.toolName}`, () =>
        executeFn(input.args)
      );
    },
  },
});

export type ToolExecutor = typeof toolExecutor;
