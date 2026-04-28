import * as restate from "@restatedev/restate-sdk";
import type { ServerTool, ToolExecutionContext } from "@tanstack/ai";
import logger from "../../lib/logger";
import type { AgentSessionCtx } from "../../restate/services/agent-session";
import { codeModeToolNames, serverTools } from "../tools";
import { buildCodeModeTools } from "./code-mode";
import { createSandboxTools } from "./sandbox-tools";
import { createSystemTools } from "./system-tools";

export interface AgentTools {
  codeModeSystemPrompt: string;
  tools: ServerTool[];
}

const codeModeSet = new Set<string>(codeModeToolNames);

const CODE_MODE_SOURCE_TOOLS: ServerTool[] = serverTools.filter((t) =>
  codeModeSet.has(t.name)
);
const DIRECT_SOURCE_TOOLS: ServerTool[] = serverTools.filter(
  (t) => !codeModeSet.has(t.name) && typeof t.execute === "function"
);

function wrapTool(
  ctx: AgentSessionCtx,
  tool: ServerTool,
  stepPrefix: string,
  nextIndex: () => number
): ServerTool {
  // biome-ignore lint/style/noNonNullAssertion: callers only pass tools with execute present
  const executeFn = tool.execute!;
  return {
    ...tool,
    execute: async (args: unknown, context?: ToolExecutionContext) => {
      const callIndex = nextIndex();
      try {
        return await ctx.run(`${stepPrefix}:${callIndex}`, () =>
          executeFn(args, context)
        );
      } catch (error) {
        if (error instanceof restate.RestateError) {
          throw error;
        }
        logger.warn(
          { err: error, tool: stepPrefix, callIndex },
          "caught non-RestateError in tool wrapper"
        );
        return {
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  };
}

export function buildAgentTools(
  ctx: AgentSessionCtx,
  actorId: string,
  sandboxId: string | undefined
): AgentTools {
  let toolCallCounter = 0;
  const nextIndex = () => toolCallCounter++;

  const { tool: codeModeTool, systemPrompt: codeModeSystemPrompt } =
    buildCodeModeTools(CODE_MODE_SOURCE_TOOLS);

  const wrappedCodeModeTool = wrapTool(
    ctx,
    codeModeTool,
    "tool:codeMode",
    nextIndex
  );

  const directTools = DIRECT_SOURCE_TOOLS.map((tool) =>
    wrapTool(ctx, tool, `tool:${tool.name}`, nextIndex)
  );

  const systemTools = createSystemTools(ctx, actorId, sandboxId);
  const sandboxTools = createSandboxTools(ctx, sandboxId);

  return {
    tools: [
      wrappedCodeModeTool,
      ...directTools,
      ...systemTools,
      ...sandboxTools,
    ],
    codeModeSystemPrompt,
  };
}
