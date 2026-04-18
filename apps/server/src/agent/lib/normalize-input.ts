import {
  SendAgentSessionMessageInputSchema,
  SUBAGENT_RESULT_PART_TYPE,
} from "@rekn/contracts";
import type { UIMessage } from "@tanstack/ai";
import { z } from "zod";

const TanStackChatInputSchema = z.object({
  messages: z.array(z.custom<UIMessage>()),
  // `data.actorId` is required — every TanStack-shape request must identify
  // its actor so lifecycle streams and sticky-actor invariants can't silently
  // break when a caller forgets to include it.
  data: z
    .object({
      actorId: z.string().min(1),
    })
    .loose(),
});

export type MessageInput =
  | z.infer<typeof TanStackChatInputSchema>
  | z.infer<typeof SendAgentSessionMessageInputSchema>;

function createUserMessage(input: { id: string; content: string }): UIMessage {
  return {
    id: input.id,
    role: "user",
    parts: [{ type: "text", content: input.content }],
  };
}

function createSubagentResultMessage(input: {
  id: string;
  agentId: string;
  task: string;
  result: string;
}): UIMessage {
  return {
    id: input.id,
    role: "user",
    parts: [
      // Custom part: UI detects this and renders a result card.
      {
        type: SUBAGENT_RESULT_PART_TYPE,
        agentId: input.agentId,
        task: input.task,
        result: input.result,
      },
      // Plain-text shadow so the LLM adapter has content to serialize
      // when converting this message for the model.
      {
        type: "text",
        content: `[Subagent "${input.task}" (${input.agentId}) result]\n\n${input.result}`,
      },
    ],
  } as UIMessage;
}

export function normalizeInput({
  input,
  currentMessages,
  fallbackMessageId,
}: {
  input: MessageInput;
  currentMessages: UIMessage[];
  fallbackMessageId: string;
}): { messages: UIMessage[]; latestUserMessage: UIMessage } {
  // Cheap discriminator — TanStack chat payloads carry `messages[]`, the
  // legacy/subagent path carries `content`. Avoids running a full Zod parse
  // of the whole message history on the hot path when unnecessary.
  const isTanstackShape = Array.isArray(
    (input as { messages?: unknown }).messages
  );

  if (isTanstackShape) {
    const tanstackInput = TanStackChatInputSchema.parse(input);
    const latestUserMessage = [...tanstackInput.messages]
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

  const latestUserMessage = legacyInput.subagentResult
    ? createSubagentResultMessage({
        id: legacyInput.messageId ?? fallbackMessageId,
        agentId: legacyInput.subagentResult.agentId,
        task: legacyInput.subagentResult.task,
        result: legacyInput.content,
      })
    : createUserMessage({
        id: legacyInput.messageId ?? fallbackMessageId,
        content: legacyInput.content,
      });

  return {
    messages: [...currentMessages, latestUserMessage],
    latestUserMessage,
  };
}
