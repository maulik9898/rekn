import type { StreamChunk } from "@tanstack/ai";

type TextStartChunk = Extract<StreamChunk, { type: "TEXT_MESSAGE_START" }>;

interface BufferedText {
  content: string;
  start: TextStartChunk;
}

interface CompactAgUiEmitterConfig {
  publish: (chunk: StreamChunk) => Promise<void> | void;
}

function isVolatileCustomEvent(chunk: StreamChunk): boolean {
  return chunk.type === "CUSTOM" && chunk.name.startsWith("code_mode:");
}

export function createCompactAgUiEmitter({
  publish,
}: CompactAgUiEmitterConfig) {
  const pendingText = new Map<string, BufferedText>();

  const flushText = async (messageId: string): Promise<boolean> => {
    const buffered = pendingText.get(messageId);
    if (!buffered) {
      return false;
    }

    pendingText.delete(messageId);
    await publish(buffered.start);

    if (buffered.content.length > 0) {
      await publish({
        type: "TEXT_MESSAGE_CONTENT",
        messageId,
        delta: buffered.content,
        content: buffered.content,
        model: buffered.start.model,
        timestamp: buffered.start.timestamp,
      } as StreamChunk);
    }

    return true;
  };

  const emit = async (chunk: StreamChunk): Promise<void> => {
    if (chunk.type === "TEXT_MESSAGE_START") {
      pendingText.set(chunk.messageId, { content: "", start: chunk });
      return;
    }

    if (chunk.type === "TEXT_MESSAGE_CONTENT") {
      const buffered = pendingText.get(chunk.messageId);
      if (!buffered) {
        return;
      }
      buffered.content = chunk.content ?? `${buffered.content}${chunk.delta}`;
      return;
    }

    if (chunk.type === "TEXT_MESSAGE_END") {
      const flushed = await flushText(chunk.messageId);
      if (flushed) {
        await publish(chunk);
      }
      return;
    }

    if (chunk.type === "TOOL_CALL_ARGS") {
      return;
    }

    if (isVolatileCustomEvent(chunk)) {
      return;
    }

    await publish(chunk);
  };

  const flush = async (): Promise<void> => {
    for (const messageId of [...pendingText.keys()]) {
      await flushText(messageId);
    }
  };

  return { emit, flush };
}
