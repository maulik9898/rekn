import { compactEvents } from "@ag-ui/client";
import {
  type TanStackChunk,
  toMessageEchoChunks,
} from "@durable-streams/tanstack-ai-transport";
import {
  SendAgentSessionMessageInputSchema,
  WeatherToolInputSchema,
} from "@rekn/contracts";
import { env } from "@rekn/env/server";
import * as restate from "@restatedev/restate-sdk";
import {
  type ChatMiddleware,
  chat,
  convertMessagesToModelMessages,
  type StreamChunk,
  StreamProcessor,
  toolDefinition,
  type UIMessage,
} from "@tanstack/ai";
import { createAnthropicChat } from "@tanstack/ai-anthropic";
import { z } from "zod";

import {
  appendSessionChunkBatch,
  ensureSessionStream,
} from "../../durable-streams/session-stream";

const MESSAGES_STATE_KEY = "messages";
const TURN_EPOCH_STATE_KEY = "turnEpoch";
const WEATHER_AGENT_SYSTEM_PROMPT = "You are a personal assistant.";

const TanStackAgentSessionMessageInputSchema = z.object({
  messages: z.array(z.custom<UIMessage>()),
  data: z
    .object({
      actorId: z.string().min(1).optional(),
    })
    .passthrough()
    .optional(),
});

type AgentSessionMessageInput =
  | z.infer<typeof TanStackAgentSessionMessageInputSchema>
  | z.infer<typeof SendAgentSessionMessageInputSchema>;

const getWeatherToolDefinition = toolDefinition({
  name: "getWeather",
  description: "Get weather for a city.",
  inputSchema: WeatherToolInputSchema,
  outputSchema: z.object({
    city: z.string(),
    condition: z.string(),
    temperatureCelsius: z.number(),
  }),
});

function createUserMessage(input: { id: string; content: string }): UIMessage {
  return {
    id: input.id,
    role: "user",
    parts: [{ type: "text", content: input.content }],
  };
}

function normalizeMessageInput({
  input,
  currentMessages,
  fallbackMessageId,
}: {
  input: AgentSessionMessageInput;
  currentMessages: UIMessage[];
  fallbackMessageId: string;
}): { messages: UIMessage[]; latestUserMessage: UIMessage } {
  const tanstackInput = TanStackAgentSessionMessageInputSchema.safeParse(input);

  if (tanstackInput.success) {
    const latestUserMessage = [...tanstackInput.data.messages]
      .reverse()
      .find((message) => message.role === "user");

    if (!latestUserMessage) {
      throw new Error("TanStack chat request must include a user message");
    }

    return {
      messages: [...currentMessages, latestUserMessage],
      latestUserMessage,
    };
  }

  const legacyInput = SendAgentSessionMessageInputSchema.parse(input);
  const latestUserMessage = createUserMessage({
    id: legacyInput.messageId ?? fallbackMessageId,
    content: legacyInput.content,
  });

  return {
    messages: [...currentMessages, latestUserMessage],
    latestUserMessage,
  };
}

function createAnthropicAdapter(ctx: restate.ObjectContext) {
  const adapter = createAnthropicChat(
    "claude-sonnet-4-5",
    env.ANTHROPIC_API_KEY,

    { baseURL: env.ANTHROPIC_BASE_URL }
  );
  let llmCallIndex = 0;

  return {
    ...adapter,
    async *chatStream(options: Parameters<typeof adapter.chatStream>[0]) {
      const stepIndex = llmCallIndex++;
      const chunks = await ctx.run(`llm:${stepIndex.toString()}`, async () => {
        const bufferedChunks: StreamChunk[] = [];

        for await (const chunk of adapter.chatStream(options)) {
          bufferedChunks.push(chunk);
        }

        return bufferedChunks;
      });

      // StreamChunk (TanStack AI) and BaseEvent (AG-UI) are structurally
      // identical at runtime but independently typed. compactEvents merges
      // TEXT_MESSAGE_CONTENT deltas and TOOL_CALL_ARGS into single events.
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

function executeWeatherTool(args: unknown) {
  const parsed = WeatherToolInputSchema.parse(args);

  return {
    city: parsed.city,
    condition: "sunny",
    temperatureCelsius: 24,
  };
}

function createRestateToolMiddleware(
  ctx: restate.ObjectContext
): ChatMiddleware {
  return {
    onBeforeToolCall: async (_middlewareContext, toolContext) => {
      try {
        const result = await ctx.run(
          `tool:${toolContext.toolName}:${toolContext.toolCallId}`,
          async () => executeWeatherTool(toolContext.args)
        );

        return { type: "skip", result };
      } catch (error) {
        return {
          type: "skip",
          result: {
            error: error instanceof Error ? error.message : String(error),
          },
        };
      }
    },
  };
}

export const agentSession = restate.object({
  name: "AgentSession",
  handlers: {
    message: async (
      ctx: restate.ObjectContext,
      input: AgentSessionMessageInput
    ): Promise<{ accepted: true }> => {
      const sessionId = ctx.key;
      const currentMessages =
        (await ctx.get<UIMessage[]>(MESSAGES_STATE_KEY)) ?? [];
      const lastCompletedEpoch =
        (await ctx.get<number>(TURN_EPOCH_STATE_KEY)) ?? 0;
      const turnEpoch = lastCompletedEpoch + 1;
      let producerSeq = 0;

      let chunkBuffer: TanStackChunk[] = [];
      const flushChunks = async () => {
        if (chunkBuffer.length === 0) {
          return;
        }
        const batch = chunkBuffer;
        chunkBuffer = [];
        await appendSessionChunkBatch({
          sessionId,
          chunks: batch,
          producerId: sessionId,
          producerEpoch: turnEpoch,
          producerSeq: producerSeq++,
        });
      };

      const { messages, latestUserMessage } = normalizeMessageInput({
        input,
        currentMessages,
        fallbackMessageId: ctx.rand.uuidv4(),
      });

      await ensureSessionStream(sessionId);

      // Batch user echo chunks into a single POST
      for (const chunk of toMessageEchoChunks(latestUserMessage)) {
        chunkBuffer.push(chunk);
      }
      await flushChunks();

      const processor = new StreamProcessor({ initialMessages: messages });
      const responseStream = chat({
        adapter: createAnthropicAdapter(ctx),
        systemPrompts: [WEATHER_AGENT_SYSTEM_PROMPT],
        messages: convertMessagesToModelMessages(messages) as never,
        maxTokens: 64_000,
        tools: [
          getWeatherToolDefinition.server(async (args) =>
            executeWeatherTool(args)
          ),
        ],
        middleware: [createRestateToolMiddleware(ctx)],
      });

      // Buffer chunks and flush at natural boundaries to minimize
      // HTTP round-trips (critical for remote durable stream latency)
      const FLUSH_EVENT_TYPES = new Set([
        "TEXT_MESSAGE_END",
        "TOOL_CALL_END",
        "STEP_FINISHED",
        "RUN_FINISHED",
      ]);

      for await (const chunk of responseStream) {
        processor.processChunk(chunk);
        chunkBuffer.push(chunk);

        if (FLUSH_EVENT_TYPES.has(chunk.type)) {
          await flushChunks();
        }
      }
      await flushChunks();

      const finalMessages = processor.getMessages();

      chunkBuffer.push({
        type: "MESSAGES_SNAPSHOT",
        messages: finalMessages,
      } as TanStackChunk);
      await flushChunks();

      ctx.set<UIMessage[]>(MESSAGES_STATE_KEY, finalMessages);
      ctx.set<number>(TURN_EPOCH_STATE_KEY, turnEpoch);

      return { accepted: true };
    },

    getHistory: restate.handlers.object.shared(
      async (ctx: restate.ObjectSharedContext) =>
        (await ctx.get<UIMessage[]>(MESSAGES_STATE_KEY)) ?? []
    ),
  },
});

export type AgentSession = typeof agentSession;
