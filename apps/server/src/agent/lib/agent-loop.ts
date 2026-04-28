import {
  type AgentLoopStrategy,
  chat,
  convertMessagesToModelMessages,
  type ServerTool,
  type StreamChunk,
  StreamProcessor,
  type UIMessage,
  untilFinishReason,
} from "@tanstack/ai";
import { toStateMessages } from "./ag-ui/state";
import type { MessageInput } from "./normalize-input";
import { normalizeInput } from "./normalize-input";
import type { createTanstackDurableChatAdapter } from "./tanstack-durable-chat";

const DRAFT_UPDATE_EVENTS = new Set([
  "RUN_ERROR",
  "TOOL_CALL_START",
  "TOOL_CALL_END",
]);

function createToolParentIdStabilizer(turnEpoch: number) {
  let currentRunId = "default";
  let currentAssistantMessageId: string | undefined;

  return (chunk: StreamChunk): StreamChunk => {
    if (chunk.type === "RUN_STARTED") {
      currentRunId = chunk.runId;
      return chunk;
    }

    if (
      chunk.type === "TEXT_MESSAGE_START" &&
      (chunk.role === "assistant" || chunk.role === "tool")
    ) {
      currentAssistantMessageId = chunk.messageId;
      return chunk;
    }

    if (chunk.type !== "TOOL_CALL_START" || chunk.parentMessageId) {
      return chunk;
    }

    const parentMessageId =
      currentAssistantMessageId ?? `assistant-${turnEpoch}-${currentRunId}`;
    currentAssistantMessageId = parentMessageId;
    return { ...chunk, parentMessageId };
  };
}

interface AgentLoopConfig {
  adapter: ReturnType<typeof createTanstackDurableChatAdapter>;
  agentLoopStrategy?: AgentLoopStrategy;
  emitChunk: (chunk: StreamChunk) => Promise<void> | void;
  input: MessageInput;
  messages: UIMessage[];
  modelOptions?: Record<string, unknown>;
  onDraftMessages: (messages: UIMessage[]) => Promise<void>;
  systemPrompts: string[];
  tools: ServerTool[];
  turnEpoch: number;
}

interface AgentLoopResult {
  finalMessages: UIMessage[];
  lastAssistant?: UIMessage;
}

/**
 * Stateless agent loop — receives messages as input and returns finalMessages.
 * Does NOT read/write Restate K/V state.
 */
export async function createAgentLoop(
  config: AgentLoopConfig
): Promise<AgentLoopResult> {
  const {
    input,
    tools,
    systemPrompts,
    adapter,
    agentLoopStrategy = untilFinishReason(["stop", "length"]),
    emitChunk,
    modelOptions,
    onDraftMessages,
    messages: currentMessages,
    turnEpoch,
  } = config;

  const { messages } = normalizeInput({
    input,
    currentMessages,
  });

  const persistDraft = async (processor: StreamProcessor): Promise<void> => {
    await onDraftMessages(toStateMessages(processor.getMessages()));
  };

  const processor = new StreamProcessor({ initialMessages: messages });
  const stabilizeToolParentId = createToolParentIdStabilizer(turnEpoch);
  await persistDraft(processor);

  const responseStream = chat({
    adapter,
    agentLoopStrategy,
    systemPrompts,
    messages: convertMessagesToModelMessages(messages) as never,
    modelOptions,
    tools,
  });

  for await (const rawChunk of responseStream) {
    const chunk = stabilizeToolParentId(rawChunk);
    processor.processChunk(chunk);
    await emitChunk(chunk);

    if (DRAFT_UPDATE_EVENTS.has(chunk.type)) {
      await persistDraft(processor);
    }
  }

  const finalMessages = toStateMessages(processor.getMessages());
  const lastAssistant = finalMessages
    .filter((m) => m.role === "assistant")
    .at(-1);

  return { finalMessages, lastAssistant };
}
