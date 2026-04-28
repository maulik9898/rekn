import type { UIMessage } from "@tanstack/ai";

export function toStateMessages(messages: UIMessage[]): UIMessage[] {
  return messages.map((message) => {
    const { createdAt: _createdAt, ...stableMessage } = message;
    return stableMessage;
  });
}
