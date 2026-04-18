import { deriveSubagentId } from "@rekn/contracts";
import { createSubagentDef } from "@rekn/contracts/tools";
import { RestatePromise } from "@restatedev/restate-sdk";
import type { ServerTool } from "@tanstack/ai";
// Type-only import breaks the circular dependency at runtime
import type {
  AgentSession,
  AgentSessionCtx,
  MessageResult,
} from "../../restate/services/agent-session";
import { SUBAGENT_BLOCKING_TIMEOUT } from "../constants";
import { extractText } from "./utils";

export function createSystemTools(
  ctx: AgentSessionCtx,
  agentSessionDef: AgentSession,
  actorId: string
): ServerTool[] {
  const createSubagentTool = createSubagentDef.server(async (args, context) => {
    const toolCallId = context?.toolCallId;
    if (!toolCallId) {
      throw new Error(
        "createSubagent requires toolCallId from execution context"
      );
    }

    const children = args.tasks.map((t, index) => ({
      childId: deriveSubagentId(ctx.key, toolCallId, index),
      task: t.task,
    }));

    if (args.blocking) {
      return await spawnBlocking(ctx, agentSessionDef, actorId, children);
    }

    return spawnAsync(ctx, agentSessionDef, actorId, children);
  });

  return [createSubagentTool];
}

interface ChildSpec {
  childId: string;
  task: string;
}

async function spawnBlocking(
  ctx: AgentSessionCtx,
  agentSessionDef: AgentSession,
  actorId: string,
  children: ChildSpec[]
) {
  const childCalls = children.map((c) =>
    ctx.objectClient(agentSessionDef, c.childId).message({
      content: c.task,
      sessionId: c.childId,
      actorId,
    })
  );

  // allSettled so one failure doesn't abort others; orTimeout prevents indefinite suspension
  const settled = await RestatePromise.allSettled(childCalls).orTimeout(
    SUBAGENT_BLOCKING_TIMEOUT
  );

  return {
    agents: children.map((c, i) => {
      const outcome = settled[i] as PromiseSettledResult<MessageResult>;
      if (outcome.status === "fulfilled") {
        return {
          agentId: c.childId,
          task: c.task,
          status: "completed" as const,
          result: extractText(outcome.value.finalMessage),
          streamUrl: c.childId,
        };
      }
      return {
        agentId: c.childId,
        task: c.task,
        status: "completed" as const,
        result: `[Error] ${outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason)}`,
        streamUrl: c.childId,
      };
    }),
  };
}

function spawnAsync(
  ctx: AgentSessionCtx,
  agentSessionDef: AgentSession,
  actorId: string,
  children: ChildSpec[]
) {
  for (const c of children) {
    ctx.objectSendClient(agentSessionDef, c.childId).message({
      content: c.task,
      sessionId: c.childId,
      actorId,
      parentSessionId: ctx.key,
      subagentTask: c.task,
    });
  }

  return {
    agents: children.map((c) => ({
      agentId: c.childId,
      task: c.task,
      status: "running" as const,
      result: null,
      streamUrl: c.childId,
    })),
  };
}
