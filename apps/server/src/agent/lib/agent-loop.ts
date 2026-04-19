import {
  type TanStackChunk,
  toMessageEchoChunks,
} from "@durable-streams/tanstack-ai-transport";
import { TURN_STATUS_EVENT, type TurnStatusEvent } from "@rekn/contracts";
import type * as restate from "@restatedev/restate-sdk";
import {
  type AgentLoopStrategy,
  chat,
  convertMessagesToModelMessages,
  type ServerTool,
  StreamProcessor,
  type UIMessage,
  untilFinishReason,
} from "@tanstack/ai";
import type { MessageInput } from "./normalize-input";
import { normalizeInput } from "./normalize-input";
import { createChunkPublisher } from "./stream-publisher";
import type { createTanstackDurableChatAdapter } from "./tanstack-durable-chat";

// Workaround: @durable-streams/tanstack-ai-transport doesn't handle
// TOOL_CALL_* events in applyChunksToMessages. Remove when upstream is fixed.
const SNAPSHOT_EVENT_TYPES = new Set(["TOOL_CALL_END", "STEP_FINISHED"]);

export interface AgentLoopConfig {
  adapter: ReturnType<typeof createTanstackDurableChatAdapter>;
  agentLoopStrategy?: AgentLoopStrategy;
  // biome-ignore lint/suspicious/noExplicitAny: loop is state-agnostic, only uses ctx.key/ctx.rand/ctx.run
  ctx: restate.ObjectContext<any>;
  input: MessageInput;
  messages: UIMessage[];
  modelOptions?: Record<string, unknown>;
  systemPrompts: string[];
  tools: ServerTool[];
  turnEpoch: number;
}

export interface AgentLoopResult {
  finalMessages: UIMessage[];
  lastAssistant?: UIMessage;
}

/**
 * Stateless agent loop — receives messages + turnEpoch as inputs,
 * returns finalMessages as output. Does NOT read/write Restate K/V state.
 */
export async function createAgentLoop(
  config: AgentLoopConfig
): Promise<AgentLoopResult> {
  const {
    ctx,
    input,
    tools,
    systemPrompts,
    adapter,
    agentLoopStrategy = untilFinishReason(["stop", "length"]),
    modelOptions,
    messages: currentMessages,
    turnEpoch,
  } = config;

  const sessionId = ctx.key;

  const { messages, latestUserMessage } = normalizeInput({
    input,
    currentMessages,
    fallbackMessageId: ctx.rand.uuidv4(),
  });

  const publisher = createChunkPublisher(sessionId, turnEpoch);

  const publishSnapshot = async (msgs: UIMessage[]) => {
    await publisher.push({
      type: "MESSAGES_SNAPSHOT",
      messages: msgs,
    } as TanStackChunk);
    await publisher.flush();
  };

  const publishTurnStatus = async (status: TurnStatusEvent["status"]) => {
    await publisher.push({
      type: "CUSTOM",
      timestamp: Date.now(),
      name: TURN_STATUS_EVENT,
      value: { status } satisfies TurnStatusEvent,
    } as TanStackChunk);
    await publisher.flush();
  };

  try {
    // Seed snapshot so late-joining clients can catch up
    await publishSnapshot(messages);

    for (const chunk of toMessageEchoChunks(latestUserMessage)) {
      await publisher.push(chunk);
    }
    await publisher.flush();

    await publishTurnStatus("started");

    const processor = new StreamProcessor({ initialMessages: messages });
    const responseStream = chat({
      adapter,
      agentLoopStrategy,
      systemPrompts,
      messages: convertMessagesToModelMessages(messages) as never,
      modelOptions,
      tools,
    });

    for await (const chunk of responseStream) {
      processor.processChunk(chunk);
      await publisher.push(chunk);

      if (SNAPSHOT_EVENT_TYPES.has(chunk.type)) {
        await publishSnapshot(processor.getMessages());
      }
    }

    await publishTurnStatus("finished");

    const finalMessages = processor.getMessages();
    await publishSnapshot(finalMessages);
    await publisher.flush();

    const lastAssistant = finalMessages
      .filter((m) => m.role === "assistant")
      .at(-1);

    return { finalMessages, lastAssistant };
  } finally {
    // detach() swallows flush errors; the flush above is the real guarantee.
    await publisher.detach();
  }
}
