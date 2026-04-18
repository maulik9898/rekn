import { lifecycleSchema, type SessionStatus } from "@rekn/contracts";
import { env } from "@rekn/env/server";
import * as restate from "@restatedev/restate-sdk";
import type { UIMessage } from "@tanstack/ai";
import { untilFinishReason } from "@tanstack/ai";
import {
  HANDLER_ABORT_TIMEOUT,
  HANDLER_INACTIVITY_TIMEOUT,
} from "../../agent/constants";
import { createAgentLoop } from "../../agent/lib/agent-loop";
import { buildAgentTools } from "../../agent/lib/build-agent-tools";
import type { MessageInput } from "../../agent/lib/normalize-input";
import { createTanstackDurableChatAdapter } from "../../agent/lib/tanstack-durable-chat";
import { extractText } from "../../agent/lib/utils";
import { SYSTEM_PROMPT } from "../../agent/prompts/system";
import {
  appendLifecycleEvent,
  ensureLifecycleStream,
} from "../../durable-streams/lifecycle-stream";
import { ensureSessionStream } from "../../durable-streams/session-stream";

function getSubagentParentInfo(
  input: MessageInput
): { parentSessionId: string; subagentTask: string } | null {
  if (!("parentSessionId" in input && input.parentSessionId)) {
    return null;
  }
  return {
    parentSessionId: input.parentSessionId,
    subagentTask: input.subagentTask ?? "subagent",
  };
}

// TanStack chat nests actorId under `data`; the subagent/legacy path puts it
// at the top level. Both shapes have it required by schema, so this always
// returns a non-empty string for well-formed input.
function extractActorId(input: MessageInput): string {
  const withData = input as { data?: { actorId?: string } };
  if (withData.data?.actorId) {
    return withData.data.actorId;
  }
  const withActor = input as { actorId: string };
  return withActor.actorId;
}

export interface MessageResult {
  accepted: true;
  finalMessage?: UIMessage;
}

type LastStatus = "ok" | "error" | "cancelled";

interface AgentSessionState {
  actorId: string;
  lastStatus: LastStatus;
  lifecycleStreamEnsured: boolean;
  messages: UIMessage[];
  streamEnsured: boolean;
  turnActive: boolean;
  turnEpoch: number;
  turnStartedAt: number;
}

export type AgentSessionCtx = restate.ObjectContext<AgentSessionState>;
type AgentSessionSharedCtx = restate.ObjectSharedContext<AgentSessionState>;

function classifyError(err: unknown): LastStatus {
  // 409 on TerminalError = Restate cancellation; anything else is an error.
  if (err instanceof restate.TerminalError && err.code === 409) {
    return "cancelled";
  }
  return "error";
}

function deriveStatusSnapshot(
  sessionId: string,
  state: {
    turnActive: boolean | null;
    turnEpoch: number | null;
    turnStartedAt: number | null;
    lastStatus: LastStatus | null;
  }
): SessionStatus | null {
  // Never-messaged session: no journaled turn state → "unknown" to callers.
  if (state.turnEpoch === null) {
    return null;
  }
  const status = state.turnActive
    ? "running"
    : state.lastStatus === "error"
      ? "error"
      : "idle";
  return {
    id: sessionId,
    status,
    epoch: state.turnEpoch,
    startedAt: state.turnStartedAt ?? 0,
    lastStatus: state.lastStatus ?? undefined,
  };
}

export const agentSession = restate.object({
  name: "AgentSession",
  handlers: {
    message: restate.handlers.object.exclusive(
      {
        inactivityTimeout: HANDLER_INACTIVITY_TIMEOUT,
        abortTimeout: HANDLER_ABORT_TIMEOUT,
      },
      async (
        ctx: AgentSessionCtx,
        input: MessageInput
      ): Promise<MessageResult> => {
        const [
          priorMessages,
          priorEpoch,
          streamEnsured,
          lifecycleStreamEnsured,
          priorActorId,
        ] = await Promise.all([
          ctx.get("messages"),
          ctx.get("turnEpoch"),
          ctx.get("streamEnsured"),
          ctx.get("lifecycleStreamEnsured"),
          ctx.get("actorId"),
        ]);
        const messages = priorMessages ?? [];
        const turnEpoch = (priorEpoch ?? 0) + 1;

        // Fence epoch BEFORE streaming — crash-restart gets a fresh epoch
        // instead of reusing the old one (durable stream dedup would reject).
        ctx.set("turnEpoch", turnEpoch);

        // Sticky actorId: first write wins; later messages ignore any
        // divergent value on the wire.
        const actorId = priorActorId ?? extractActorId(input);
        if (!priorActorId) {
          ctx.set("actorId", actorId);
        }

        if (!streamEnsured) {
          await ctx.run("ensure-stream", () => ensureSessionStream(ctx.key));
          ctx.set("streamEnsured", true);
        }

        const turnStartedAt = await ctx.date.now();
        ctx.set("turnActive", true);
        ctx.set("turnStartedAt", turnStartedAt);

        if (!lifecycleStreamEnsured) {
          await ctx.run("ensure-lifecycle-stream", () =>
            ensureLifecycleStream(actorId)
          );
          ctx.set("lifecycleStreamEnsured", true);
        }

        const startedTxid = ctx.rand.uuidv4();
        await ctx.run("emit-started", () =>
          appendLifecycleEvent({
            actorId,
            // upsert (not update) — first-turn rows have no prior entry and
            // tanstack-db silently drops `update` events against unknown keys.
            event: lifecycleSchema.sessions.upsert({
              value: {
                id: ctx.key,
                status: "running",
                epoch: turnEpoch,
                startedAt: turnStartedAt,
              },
              headers: { txid: startedTxid },
            }),
          })
        );

        let lastStatus: LastStatus = "ok";
        try {
          const { tools, codeModeSystemPrompt } = buildAgentTools(
            ctx,
            agentSession,
            actorId
          );

          const { finalMessages, lastAssistant } = await createAgentLoop({
            ctx,
            input,
            tools,
            messages,
            turnEpoch,
            systemPrompts: [SYSTEM_PROMPT, codeModeSystemPrompt],
            adapter: createTanstackDurableChatAdapter(ctx, {
              model: "gpt-5.4-mini",
              apiKey: env.ANTHROPIC_API_KEY,
              baseURL: env.ANTHROPIC_BASE_URL,
            }),
            agentLoopStrategy: untilFinishReason(["stop", "length"]),
            modelOptions: { store: false },
          });

          // StreamProcessor stamps `new Date()` into messages — journal the
          // result so replays read the pinned value instead of drifting.
          const pinnedMessages = await ctx.run(
            "pin-final-messages",
            async () => finalMessages
          );
          ctx.set("messages", pinnedMessages);

          const parentInfo = getSubagentParentInfo(input);
          if (parentInfo && lastAssistant) {
            const resultText = extractText(lastAssistant);
            ctx
              .objectSendClient(agentSession, parentInfo.parentSessionId)
              .message({
                sessionId: parentInfo.parentSessionId,
                content: resultText,
                actorId,
                subagentResult: {
                  agentId: ctx.key,
                  task: parentInfo.subagentTask,
                },
              });
          }

          return { accepted: true, finalMessage: lastAssistant };
        } catch (err) {
          lastStatus = classifyError(err);
          throw err;
        } finally {
          ctx.set("turnActive", false);
          ctx.set("lastStatus", lastStatus);

          const finishedTxid = ctx.rand.uuidv4();
          const finalStatus =
            lastStatus === "ok"
              ? "idle"
              : lastStatus === "cancelled"
                ? "idle"
                : "error";
          await ctx.run("emit-finished", () =>
            appendLifecycleEvent({
              actorId,
              event: lifecycleSchema.sessions.upsert({
                value: {
                  id: ctx.key,
                  status: finalStatus,
                  epoch: turnEpoch,
                  startedAt: turnStartedAt,
                  lastStatus,
                },
                headers: { txid: finishedTxid },
              }),
            })
          );
        }
      }
    ),

    getHistory: restate.handlers.object.shared(
      async (ctx: AgentSessionSharedCtx) => (await ctx.get("messages")) ?? []
    ),

    getStatus: restate.handlers.object.shared(
      async (ctx: AgentSessionSharedCtx): Promise<SessionStatus | null> => {
        const [turnActive, turnEpoch, turnStartedAt, lastStatus] =
          await Promise.all([
            ctx.get("turnActive"),
            ctx.get("turnEpoch"),
            ctx.get("turnStartedAt"),
            ctx.get("lastStatus"),
          ]);
        return deriveStatusSnapshot(ctx.key, {
          turnActive,
          turnEpoch,
          turnStartedAt,
          lastStatus,
        });
      }
    ),
  },
});

export type AgentSession = typeof agentSession;
