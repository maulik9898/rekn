// ⚠️ DO NOT REMOVE THIS COMMENT OR RE-ENABLE compactEvents WITHOUT FIRST
// READING issues/002-duplicate-tool-calls-parser-bug.md.
//
// compactEvents from @ag-ui/client reorders stream chunks so that TOOL_CALL_*
// events land before TEXT_MESSAGE_START within the same run. That ordering
// trips a parser bug in @tanstack/ai's StreamProcessor: it creates a synthetic
// `msg-*` id for the tool, renames the message on TEXT_MESSAGE_START, but
// never updates `toolCallToMessage`, so the later result-bearing TOOL_CALL_END
// is silently dropped. Net effect in the UI: tool cards stuck on RUNNING and
// stale `toolCallId`s re-executing on the next turn.
//
// Disabling the import is intentional — confirmed across sessions f9041909,
// 02898101, 0c4767f5, 5382a881. See the issue file for full evidence,
// reproduction, and the upstream patch needed before this can be re-enabled.
// import { compactEvents } from "@ag-ui/client";
import type * as restate from "@restatedev/restate-sdk";
import type { StreamChunk } from "@tanstack/ai";
import { createOpenaiChat, type OpenAIChatModel } from "@tanstack/ai-openai";

interface DurableChatAdapterConfig {
  apiKey: string;
  baseURL?: string;
  model: OpenAIChatModel;
}

function ensureRunFinishedChunk(
  buffered: StreamChunk[],
  model: OpenAIChatModel,
  stepIndex: number
): void {
  let runFinished = buffered.find((c) => c.type === "RUN_FINISHED");
  const hasToolCalls = buffered.some((c) => c.type === "TOOL_CALL_START");

  if (!runFinished) {
    const runStarted = buffered.find((c) => c.type === "RUN_STARTED");
    const lastChunkWithModel = buffered.findLast(
      (c): c is StreamChunk & { model: string } =>
        "model" in c && typeof c.model === "string"
    );
    runFinished = {
      type: "RUN_FINISHED",
      runId:
        runStarted?.type === "RUN_STARTED"
          ? runStarted.runId
          : `run-${stepIndex.toString()}`,
      model: lastChunkWithModel?.model ?? model,
      timestamp: Date.now(),
      usage: {
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
      },
      finishReason: hasToolCalls ? "tool_calls" : "stop",
    };
    buffered.push(runFinished);
  }

  // Normalize finishReason: some models (e.g. gpt-5.4-mini) return "stop"
  // even when tool calls are present. TanStack AI requires "tool_calls"
  // to enter the executeToolCalls phase.
  if (hasToolCalls && runFinished.finishReason !== "tool_calls") {
    runFinished.finishReason = "tool_calls";
  }
}

export function createTanstackDurableChatAdapter(
  // biome-ignore lint/suspicious/noExplicitAny: adapter is state-agnostic, only uses ctx.run
  ctx: restate.ObjectContext<any>,
  config: DurableChatAdapterConfig
) {
  const adapter = createOpenaiChat(config.model, config.apiKey, {
    baseURL: config.baseURL,
  });
  let llmCallIndex = 0;

  return {
    ...adapter,
    async *chatStream(options: Parameters<typeof adapter.chatStream>[0]) {
      const stepIndex = llmCallIndex++;
      const chunks = await ctx.run(`llm:${stepIndex.toString()}`, async () => {
        const buffered: StreamChunk[] = [];
        for await (const chunk of adapter.chatStream(options)) {
          buffered.push(chunk);
        }

        const errorChunk = buffered.find((c) => c.type === "RUN_ERROR");
        if (errorChunk) {
          const msg = errorChunk.error.message ?? "LLM call failed";
          // Plain Error → Restate retries with exponential backoff
          throw new Error(msg);
        }

        ensureRunFinishedChunk(buffered, config.model, stepIndex);

        return buffered;
      });

      // ⚠️ DO NOT REMOVE THIS COMMENT. compactEvents from @ag-ui/client is
      // intentionally bypassed here — it triggers a tool-result drop bug in
      // @tanstack/ai's StreamProcessor. See issues/002-duplicate-tool-calls-
      // parser-bug.md before re-enabling. Direct yield preserves raw chunk
      // order from the OpenAI adapter, which avoids the reorder path.
      for (const chunk of chunks) {
        yield chunk;
      }
    },
    structuredOutput: (
      options: Parameters<typeof adapter.structuredOutput>[0]
    ) => adapter.structuredOutput(options),
  };
}
