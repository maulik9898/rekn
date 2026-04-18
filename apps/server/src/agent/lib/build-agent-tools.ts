import * as restate from "@restatedev/restate-sdk";
import type { ServerTool, ToolExecutionContext } from "@tanstack/ai";
import logger from "../../lib/logger";
import type {
  AgentSession,
  AgentSessionCtx,
} from "../../restate/services/agent-session";
import { codeModeToolNames, serverTools } from "../tools";
import { buildCodeModeTools } from "./code-mode";
import { createSystemTools } from "./system-tools";

export interface AgentTools {
  codeModeSystemPrompt: string;
  tools: ServerTool[];
}

const codeModeSet = new Set<string>(codeModeToolNames);

// Partition once at module load — `serverTools` and `codeModeToolNames` are
// both immutable imports. Keeps per-turn cost to O(1).
const CODE_MODE_SOURCE_TOOLS: ServerTool[] = serverTools.filter((t) =>
  codeModeSet.has(t.name)
);
const DIRECT_SOURCE_TOOLS: ServerTool[] = serverTools.filter(
  (t) => !codeModeSet.has(t.name) && typeof t.execute === "function"
);

type CounterFn = () => number;

type ErrorPayload = (message: string) => unknown;

/**
 * Wrap a tool's `execute` so each call journals as a single `ctx.run` step.
 * Real tool errors return the shaped payload; Restate control-flow errors
 * (TerminalError, suspension, closed, retryable) are re-thrown so the runtime
 * can drive its own retry/cancel semantics.
 */
function wrapTool(
  ctx: AgentSessionCtx,
  tool: ServerTool,
  stepPrefix: string,
  nextIndex: CounterFn,
  errorPayload: ErrorPayload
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
          "[leak-probe] caught non-RestateError in tool wrapper"
        );
        return errorPayload(
          error instanceof Error ? error.message : String(error)
        );
      }
    },
  };
}

export function buildAgentTools(
  ctx: AgentSessionCtx,
  agentSessionDef: AgentSession,
  actorId: string
): AgentTools {
  // Must be local — multiple sessions share a Node process; a module-global
  // counter would corrupt ctx.run() step names on replay.
  let toolCallCounter = 0;
  const nextIndex: CounterFn = () => toolCallCounter++;

  // Code-mode source tools are passed RAW to the V8 sandbox (no individual
  // ctx.run) so Promise.all parallelism works inside generated code. Only the
  // outer codeModeTool.execute is journaled as a batch.
  const { tool: codeModeTool, systemPrompt: codeModeSystemPrompt } =
    buildCodeModeTools(CODE_MODE_SOURCE_TOOLS);

  const wrappedCodeModeTool = wrapTool(
    ctx,
    codeModeTool,
    "tool:codeMode",
    nextIndex,
    (message) => ({ success: false, error: { message } })
  );

  const directTools = DIRECT_SOURCE_TOOLS.map((tool) =>
    wrapTool(ctx, tool, `tool:${tool.name}`, nextIndex, (message) => ({
      error: message,
    }))
  );

  // INVARIANT: system tools must NOT be wrapped in ctx.run() — they call
  // ctx.set / ctx.objectClient / ctx.rand, which are forbidden inside ctx.run.
  const systemTools = createSystemTools(ctx, agentSessionDef, actorId);

  return {
    tools: [wrappedCodeModeTool, ...directTools, ...systemTools],
    codeModeSystemPrompt,
  };
}
