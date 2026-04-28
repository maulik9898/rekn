import {
  type AgentSessionActiveRun,
  type AgentSessionActiveRunStatus,
  createSessionLifecycleEvent,
  type GetAgentSessionSnapshotResponse,
  type SessionStatus,
  TURN_STATUS_EVENT,
  type TurnStatusEvent,
} from "@rekn/contracts";
import { env } from "@rekn/env/server";
import * as restate from "@restatedev/restate-sdk";
import type { StreamChunk, UIMessage } from "@tanstack/ai";
import { untilFinishReason } from "@tanstack/ai";
import {
  HANDLER_ABORT_TIMEOUT,
  HANDLER_INACTIVITY_TIMEOUT,
} from "../../agent/constants";
import { createCompactAgUiEmitter } from "../../agent/lib/ag-ui/compact-emitter";
import { createAgentLoop } from "../../agent/lib/agent-loop";
import { buildAgentTools } from "../../agent/lib/build-agent-tools";
import type { MessageInput } from "../../agent/lib/normalize-input";
import { createChunkPublisher } from "../../agent/lib/stream-publisher";
import { createTanstackDurableChatAdapter } from "../../agent/lib/tanstack-durable-chat";
import { extractText } from "../../agent/lib/utils";
import { SYSTEM_PROMPT } from "../../agent/prompts/system";
import { publishLifecycleEvent } from "../../realtime/lifecycle-publisher";
import { AGENT_SESSION, agentSession as agentSessionRef } from "../refs";

export interface MessageResult {
  accepted: true;
  finalMessage?: UIMessage;
}

type LastStatus = "ok" | "error" | "cancelled";
type PersistActiveDraft = (
  draftMessages: UIMessage[],
  status: AgentSessionActiveRunStatus,
  draftOffset: number,
  error?: AgentSessionActiveRun["error"]
) => Promise<void>;

export interface AgentSessionState {
  activeRun: AgentSessionActiveRun;
  actorId: string;
  lastStatus: LastStatus;
  messages: UIMessage[];
  sandboxId: string;
  streamOffset: number;
  turnActive: boolean;
  turnEpoch: number;
  turnStartedAt: number;
  version: number;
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

function isActiveStatus(status: AgentSessionActiveRunStatus): boolean {
  return status === "starting" || status === "running" || status === "waiting";
}

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return "Agent run failed";
}

function finishedSessionStatus(
  lastStatus: LastStatus
): SessionStatus["status"] {
  return lastStatus === "error" ? "error" : "idle";
}

async function persistTerminalFailure({
  draftMessages,
  draftOffset,
  err,
  persistActiveDraft,
}: {
  draftMessages: UIMessage[];
  draftOffset: number;
  err: unknown;
  persistActiveDraft: PersistActiveDraft;
}): Promise<boolean> {
  if (!(err instanceof restate.TerminalError)) {
    return false;
  }

  const lastStatus = classifyError(err);
  await persistActiveDraft(
    draftMessages,
    lastStatus === "cancelled" ? "cancelled" : "failed",
    draftOffset,
    { message: errorMessage(err) }
  );
  return true;
}

async function publishChatStatus(
  ctx: AgentSessionCtx,
  sessionId: string,
  streamOffset: number,
  status: TurnStatusEvent["status"]
): Promise<number> {
  const publisher = createChunkPublisher(ctx, sessionId, streamOffset);
  return await publisher.push({
    type: "CUSTOM",
    timestamp: await ctx.date.now(),
    name: TURN_STATUS_EVENT,
    value: { status } satisfies TurnStatusEvent,
  } as StreamChunk);
}

export const agentSession = restate.object({
  name: AGENT_SESSION.name,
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
          priorActorId,
          priorSandboxId,
          priorVersion,
          priorStreamOffset,
        ] = await Promise.all([
          ctx.get("messages"),
          ctx.get("turnEpoch"),
          ctx.get("actorId"),
          ctx.get("sandboxId"),
          ctx.get("version"),
          ctx.get("streamOffset"),
        ]);
        const messages = priorMessages ?? [];
        const turnEpoch = (priorEpoch ?? 0) + 1;
        const runId = ctx.rand.uuidv4();
        let version = priorVersion ?? 0;
        let lastDraftMessages = messages;
        let streamOffset = priorStreamOffset ?? 0;
        let lastDraftOffset = streamOffset;

        const bumpVersion = () => {
          version += 1;
          ctx.set("version", version);
        };

        const persistActiveDraft = async (
          draftMessages: UIMessage[],
          status: AgentSessionActiveRunStatus,
          draftOffset: number,
          error?: AgentSessionActiveRun["error"]
        ): Promise<void> => {
          lastDraftMessages = draftMessages;
          lastDraftOffset = draftOffset;
          const updatedAt = await ctx.date.now();
          ctx.set("activeRun", {
            draftMessages,
            draftOffset: draftOffset.toString(),
            epoch: turnEpoch,
            error,
            runId,
            status,
            updatedAt,
          });
          bumpVersion();
        };

        ctx.set("turnEpoch", turnEpoch);

        const actorId = priorActorId ?? input.actorId;
        if (!priorActorId) {
          ctx.set("actorId", actorId);
        }

        if (!priorSandboxId && input.sandboxId) {
          ctx.set("sandboxId", input.sandboxId);
        }

        const turnStartedAt = await ctx.date.now();
        ctx.set("turnActive", true);
        ctx.set("turnStartedAt", turnStartedAt);

        const startedTxid = ctx.rand.uuidv4();
        await publishLifecycleEvent(
          ctx,
          actorId,
          createSessionLifecycleEvent({
            txid: startedTxid,
            status: {
              id: ctx.key,
              status: "running",
              epoch: turnEpoch,
              startedAt: turnStartedAt,
            },
          })
        );
        streamOffset = await publishChatStatus(
          ctx,
          ctx.key,
          streamOffset,
          "started"
        );

        let lastStatus: LastStatus = "ok";
        let shouldFinalizeTurn = true;
        let flushLiveChunks: (() => Promise<void>) | undefined;
        try {
          const liveChunkTimestamp = await ctx.date.now();
          const sandboxId = (priorSandboxId ?? input.sandboxId) || undefined;
          const { tools, codeModeSystemPrompt } = buildAgentTools(
            ctx,
            actorId,
            sandboxId
          );
          const chunkPublisher = createChunkPublisher(
            ctx,
            ctx.key,
            streamOffset
          );
          const liveChunks = createCompactAgUiEmitter({
            publish: (chunk) => {
              streamOffset = chunkPublisher.push({
                ...chunk,
                timestamp: liveChunkTimestamp,
              } as StreamChunk);
            },
          });
          flushLiveChunks = liveChunks.flush;

          const { finalMessages, lastAssistant } = await createAgentLoop({
            emitChunk: liveChunks.emit,
            input,
            tools,
            messages,
            turnEpoch,
            systemPrompts: [SYSTEM_PROMPT, codeModeSystemPrompt],
            onDraftMessages: (draftMessages) =>
              persistActiveDraft(draftMessages, "running", streamOffset),
            adapter: createTanstackDurableChatAdapter(ctx, {
              model: "gpt-5.4-mini",
              apiKey: env.ANTHROPIC_API_KEY,
              baseURL: env.ANTHROPIC_BASE_URL,
            }),
            agentLoopStrategy: untilFinishReason(["stop", "length"]),
            modelOptions: { store: false },
          });
          await liveChunks.flush();
          streamOffset = chunkPublisher.push({
            type: "MESSAGES_SNAPSHOT",
            timestamp: await ctx.date.now(),
            messages: finalMessages,
          } as StreamChunk);

          const pinnedMessages = await ctx.run(
            "pin-final-messages",
            async () => finalMessages
          );
          ctx.set("messages", pinnedMessages);
          ctx.clear("activeRun");
          bumpVersion();

          if (input.kind === "user" && input.parentSessionId && lastAssistant) {
            const { parentSessionId } = input;
            agentSessionRef.sendClient(ctx, parentSessionId).message({
              kind: "subagentResult",
              sessionId: parentSessionId,
              content: extractText(lastAssistant),
              actorId,
              agentId: ctx.key,
              messageId: ctx.rand.uuidv4(),
              task: input.content,
            });
          }

          return { accepted: true, finalMessage: lastAssistant };
        } catch (err) {
          lastStatus = classifyError(err);
          if (flushLiveChunks) {
            await flushLiveChunks();
            lastDraftOffset = Math.max(lastDraftOffset, streamOffset);
          }
          shouldFinalizeTurn = await persistTerminalFailure({
            draftMessages: lastDraftMessages,
            draftOffset: lastDraftOffset,
            err,
            persistActiveDraft,
          });
          streamOffset = Math.max(streamOffset, lastDraftOffset);
          throw err;
        } finally {
          if (shouldFinalizeTurn) {
            ctx.set("turnActive", false);
            ctx.set("lastStatus", lastStatus);
            streamOffset = await publishChatStatus(
              ctx,
              ctx.key,
              streamOffset,
              "finished"
            );
            ctx.set("streamOffset", streamOffset);

            const finishedTxid = ctx.rand.uuidv4();
            await publishLifecycleEvent(
              ctx,
              actorId,
              createSessionLifecycleEvent({
                txid: finishedTxid,
                status: {
                  id: ctx.key,
                  status: finishedSessionStatus(lastStatus),
                  epoch: turnEpoch,
                  startedAt: turnStartedAt,
                  lastStatus,
                },
              })
            );
          }
        }
      }
    ),

    getSnapshot: restate.handlers.object.shared(
      async (
        ctx: AgentSessionSharedCtx
      ): Promise<GetAgentSessionSnapshotResponse> => {
        const [
          messages,
          activeRun,
          turnActive,
          turnEpoch,
          turnStartedAt,
          lastStatus,
          version,
          streamOffset,
        ] = await Promise.all([
          ctx.get("messages"),
          ctx.get("activeRun"),
          ctx.get("turnActive"),
          ctx.get("turnEpoch"),
          ctx.get("turnStartedAt"),
          ctx.get("lastStatus"),
          ctx.get("version"),
          ctx.get("streamOffset"),
        ]);
        const effectiveTurnActive =
          turnActive ?? (activeRun ? isActiveStatus(activeRun.status) : null);

        return {
          activeRun: activeRun ?? undefined,
          messages: messages ?? [],
          sessionId: ctx.key,
          status: deriveStatusSnapshot(ctx.key, {
            turnActive: effectiveTurnActive,
            turnEpoch,
            turnStartedAt,
            lastStatus,
          }),
          streamOffset:
            typeof streamOffset === "number"
              ? streamOffset.toString()
              : (messages ?? []).length === 0
                ? "0"
                : undefined,
          version: version ?? 0,
        };
      }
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
