import type * as restate from "@restatedev/restate-sdk";
import type { ServerTool } from "@tanstack/ai";
import { toolExecutor } from "../../restate/services/tool-executor";

/**
 * Wraps each tool's execute function to dispatch through ToolExecutor.
 *
 * Each proxied call becomes its own Restate service invocation, so tool
 * execution is journaled and retried independently from the agent turn.
 */
export function createRestateToolProxies(
  ctx: restate.ObjectContext,
  tools: readonly ServerTool[]
): ServerTool[] {
  return tools.map((tool) => ({
    ...tool,
    execute: async (args: unknown) => {
      try {
        return await ctx.serviceClient(toolExecutor).execute({
          toolName: tool.name,
          args,
        });
      } catch (error) {
        return {
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  }));
}
