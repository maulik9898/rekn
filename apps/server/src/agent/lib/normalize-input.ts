import {
  SUBAGENT_RESULT_PART_TYPE,
  type SubagentResultMessageInput,
  type UserMessageInput,
} from "@rekn/contracts";
import type { UIMessage } from "@tanstack/ai";

export type MessageInput = UserMessageInput | SubagentResultMessageInput;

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
}: {
  input: MessageInput;
  currentMessages: UIMessage[];
}): { messages: UIMessage[]; latestUserMessage: UIMessage } {
  const latestUserMessage: UIMessage =
    input.kind === "subagentResult"
      ? createSubagentResultMessage({
          id: input.messageId,
          agentId: input.agentId,
          task: input.task,
          result: input.content,
        })
      : createUserMessage({ id: input.messageId, content: input.content });

  return {
    messages: [...currentMessages, latestUserMessage],
    latestUserMessage,
  };
}
