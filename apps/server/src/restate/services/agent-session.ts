import {
  type TanStackChunk,
  toMessageEchoChunks,
} from "@durable-streams/tanstack-ai-transport";
import { env } from "@rekn/env/server";
import * as restate from "@restatedev/restate-sdk";
import {
  chat,
  convertMessagesToModelMessages,
  StreamProcessor,
  type UIMessage,
  untilFinishReason,
} from "@tanstack/ai";
import { buildAgentTools } from "../../agent/lib/build-agent-tools";
import {
  type MessageInput,
  normalizeInput,
} from "../../agent/lib/normalize-input";
import { createChunkPublisher } from "../../agent/lib/stream-publisher";
import { createTanstackDurableChatAdapter } from "../../agent/lib/tanstack-durable-chat";
import { SYSTEM_PROMPT } from "../../agent/prompts/system";
import { ensureSessionStream } from "../../durable-streams/session-stream";

const MESSAGES_STATE_KEY = "messages";
const TURN_EPOCH_STATE_KEY = "turnEpoch";

// Events that trigger an intermediate MESSAGES_SNAPSHOT for mid-stream catch-up
// TODO: Workaround for @durable-streams/tanstack-ai-transport not handling
// TOOL_CALL_* events in applyChunksToMessages. Remove when upstream is fixed.
const SNAPSHOT_EVENT_TYPES = new Set(["TOOL_CALL_END", "STEP_FINISHED"]);

export const agentSession = restate.object({
  name: "AgentSession",
  handlers: {
    message: restate.handlers.object.exclusive(
      {
        inactivityTimeout: { minutes: 15 },
        abortTimeout: { minutes: 5 },
      },
      async (
        ctx: restate.ObjectContext,
        input: MessageInput
      ): Promise<{ accepted: true }> => {
        const sessionId = ctx.key;
        const currentMessages =
          (await ctx.get<UIMessage[]>(MESSAGES_STATE_KEY)) ?? [];
        const lastEpoch = (await ctx.get<number>(TURN_EPOCH_STATE_KEY)) ?? 0;
        const turnEpoch = lastEpoch + 1;

        const { messages, latestUserMessage } = normalizeInput({
          input,
          currentMessages,
          fallbackMessageId: ctx.rand.uuidv4(),
        });

        const publisher = createChunkPublisher(sessionId, sessionId, turnEpoch);

        await ctx.run("ensure-stream", () => ensureSessionStream(sessionId));

        const publishSnapshot = async (msgs: UIMessage[]) => {
          publisher.push({
            type: "MESSAGES_SNAPSHOT",
            messages: msgs,
          } as TanStackChunk);
          await publisher.flush();
        };

        // Seed stream so late-joining clients can catch up (in-memory restart)
        await publishSnapshot(messages);

        // Echo user message
        for (const chunk of toMessageEchoChunks(latestUserMessage)) {
          publisher.push(chunk);
        }
        await publisher.flush();

        const { tools, codeModeSystemPrompt } = buildAgentTools(ctx);

        const processor = new StreamProcessor({ initialMessages: messages });
        const responseStream = chat({
          adapter: createTanstackDurableChatAdapter(ctx, {
            model: "gpt-5.4-mini",
            apiKey: env.ANTHROPIC_API_KEY,
            baseURL: env.ANTHROPIC_BASE_URL,
          }),
          agentLoopStrategy: untilFinishReason(["stop", "length"]),
          systemPrompts: [SYSTEM_PROMPT, codeModeSystemPrompt],
          messages: convertMessagesToModelMessages(messages) as never,
          modelOptions: {
            store: false,
          },
          tools,
        });

        for await (const chunk of responseStream) {
          processor.processChunk(chunk);
          await publisher.pushAndMaybeFlush(chunk);

          if (SNAPSHOT_EVENT_TYPES.has(chunk.type)) {
            await publishSnapshot(processor.getMessages());
          }
        }
        await publisher.flush();

        const finalMessages = processor.getMessages();
        await publishSnapshot(finalMessages);

        ctx.set<UIMessage[]>(MESSAGES_STATE_KEY, finalMessages);
        ctx.set<number>(TURN_EPOCH_STATE_KEY, turnEpoch);

        return { accepted: true };
      }
    ),

    getHistory: restate.handlers.object.shared(
      async (ctx: restate.ObjectSharedContext) =>
        (await ctx.get<UIMessage[]>(MESSAGES_STATE_KEY)) ?? []
    ),
  },
});

export type AgentSession = typeof agentSession;
