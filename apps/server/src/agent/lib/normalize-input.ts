import { SendAgentSessionMessageInputSchema } from "@rekn/contracts";
import type { UIMessage } from "@tanstack/ai";
import { z } from "zod";

const TanStackChatInputSchema = z.object({
  messages: z.array(z.custom<UIMessage>()),
  data: z
    .object({
      actorId: z.string().min(1).optional(),
    })
    .loose()
    .optional(),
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

export function normalizeInput({
  input,
  currentMessages,
  fallbackMessageId,
}: {
  input: MessageInput;
  currentMessages: UIMessage[];
  fallbackMessageId: string;
}): { messages: UIMessage[]; latestUserMessage: UIMessage } {
  const tanstackInput = TanStackChatInputSchema.safeParse(input);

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
