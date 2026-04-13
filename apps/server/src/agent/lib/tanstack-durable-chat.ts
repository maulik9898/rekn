import { compactEvents } from "@ag-ui/client";
import type * as restate from "@restatedev/restate-sdk";
import type { StreamChunk } from "@tanstack/ai";
import { createOpenaiChat, type OpenAIChatModel } from "@tanstack/ai-openai";

interface DurableChatAdapterConfig {
  apiKey: string;
  baseURL?: string;
  model: OpenAIChatModel;
}

export function createTanstackDurableChatAdapter(
  ctx: restate.ObjectContext,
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

        // Normalize finishReason: some models (e.g. gpt-5.4-mini) return "stop"
        // even when tool calls are present. TanStack AI requires "tool_calls"
        // to enter the executeToolCalls phase.
        const hasToolCalls = buffered.some((c) => c.type === "TOOL_CALL_START");
        if (hasToolCalls) {
          const runFinished = buffered.find((c) => c.type === "RUN_FINISHED");
          if (runFinished && runFinished.finishReason !== "tool_calls") {
            runFinished.finishReason = "tool_calls";
          }
        }

        return buffered;
      });

      // StreamChunk (TanStack AI) and BaseEvent (AG-UI) are structurally
      // identical at runtime (same field names, same string event type values)
      // but defined independently. compactEvents merges TEXT_MESSAGE_CONTENT
      // deltas and TOOL_CALL_ARGS into single events, reducing durable stream writes.
      const compacted = compactEvents(
        chunks as never
      ) as unknown as StreamChunk[];

      for (const chunk of compacted) {
        yield chunk;
      }
    },
    structuredOutput: (
      options: Parameters<typeof adapter.structuredOutput>[0]
    ) => adapter.structuredOutput(options),
  };
}
