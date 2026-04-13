import type * as restate from "@restatedev/restate-sdk";
import { SuperJsonSerde } from "@restatedev/vercel-ai-middleware";
import type { LanguageModelMiddleware } from "ai";

/**
 * Durable model middleware that journals both generateText and streamText calls.
 *
 * - wrapGenerate: journals the complete response (same as durableCalls).
 * - wrapStream: buffers the stream inside ctx.run, journals the buffer.
 *   On first run, chunks are enqueued live AND buffered.
 *   On replay, cached chunks are replayed from the journal — no LLM re-call.
 *
 * Based on: https://github.com/restatedev/vercel-ai-middleware/issues/20
 */
export function durableStreamCalls(
  ctx: restate.Context
): LanguageModelMiddleware {
  const runOpts = { serde: new SuperJsonSerde() };

  return {
    specificationVersion: "v3",

    wrapGenerate: async ({ doGenerate, model }) =>
      ctx.run(
        `generate:${model.modelId}`,
        () => doGenerate(),
        runOpts
      ) as ReturnType<typeof doGenerate>,

    // biome-ignore lint/suspicious/useAwait: async in start() satisfies the contract
    wrapStream: async ({ doStream, model }) => {
      let isReplay = true;

      const stream = new ReadableStream({
        async start(controller) {
          const chunks = await ctx.run(
            `stream:${model.modelId}`,
            async () => {
              isReplay = false;
              const { stream: raw } = await doStream();
              const buffered: unknown[] = [];
              const reader = raw.getReader();
              try {
                while (true) {
                  const { done, value } = await reader.read();
                  if (done) {
                    break;
                  }
                  buffered.push(value);
                  controller.enqueue(value);
                }
              } finally {
                reader.releaseLock();
              }
              return buffered;
            },
            runOpts
          );

          if (isReplay) {
            for (const chunk of chunks as unknown[]) {
              controller.enqueue(chunk);
            }
          }
          controller.close();
        },
      });

      return { stream };
    },
  };
}
