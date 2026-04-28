import { deriveSubagentId } from "@rekn/contracts";
import { createSubagentDef } from "@rekn/contracts/tools";
import { RestatePromise } from "@restatedev/restate-sdk";
import { agentSession } from "@/restate/refs";
import type {
  AgentSessionCtx,
  MessageResult,
} from "../../restate/services/agent-session";
import { SUBAGENT_BLOCKING_TIMEOUT } from "../constants";
import { markSystemTool, type SystemTool } from "./system-tool-brand";
import { extractText } from "./utils";

export function createSystemTools(
  ctx: AgentSessionCtx,
  actorId: string,
  sandboxId: string | undefined
): SystemTool[] {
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
      return await spawnBlocking(ctx, actorId, sandboxId, children);
    }

    return spawnAsync(ctx, actorId, sandboxId, children);
  });

  return [markSystemTool(createSubagentTool)];
}

interface ChildSpec {
  childId: string;
  task: string;
}

async function spawnBlocking(
  ctx: AgentSessionCtx,
  actorId: string,
  sandboxId: string | undefined,
  children: ChildSpec[]
) {
  const childCalls = children.map((c) =>
    agentSession.client(ctx, c.childId).message({
      kind: "user",
      content: c.task,
      sessionId: c.childId,
      actorId,
      sandboxId,
      messageId: ctx.rand.uuidv4(),
    })
  );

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
  actorId: string,
  sandboxId: string | undefined,
  children: ChildSpec[]
) {
  for (const c of children) {
    agentSession.sendClient(ctx, c.childId).message({
      kind: "user",
      content: c.task,
      sessionId: c.childId,
      actorId,
      sandboxId,
      messageId: ctx.rand.uuidv4(),
      parentSessionId: ctx.key,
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
