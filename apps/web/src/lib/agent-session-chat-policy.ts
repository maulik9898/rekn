import type {
  AgentSessionActiveRun,
  GetAgentSessionSnapshotResponse,
  TurnStatusEvent,
} from "@rekn/contracts";
import { TURN_STATUS_EVENT } from "@rekn/contracts";
import type { StreamChunk, UIMessage } from "@tanstack/ai";

export function extractMessageText(message: UIMessage | undefined): string {
  const parts = (
    message as { parts?: { type: string; content?: unknown }[] } | undefined
  )?.parts;
  const textPart = parts?.find((part) => part.type === "text");
  return typeof textPart?.content === "string" ? textPart.content : "";
}

export function latestUserMessage(
  messages: UIMessage[]
): UIMessage | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") {
      return messages[index];
    }
  }
}

export function messagesFromSnapshot(
  snapshot: GetAgentSessionSnapshotResponse
): UIMessage[] {
  return snapshot.activeRun?.draftMessages ?? snapshot.messages;
}

function isActiveRun(run: AgentSessionActiveRun | undefined): boolean {
  return (
    run?.status === "starting" ||
    run?.status === "running" ||
    run?.status === "waiting"
  );
}

export function isTurnActive(
  snapshot: GetAgentSessionSnapshotResponse
): boolean {
  return (
    isActiveRun(snapshot.activeRun) || snapshot.status?.status === "running"
  );
}

export function isCommittedSnapshot(
  snapshot: GetAgentSessionSnapshotResponse
): boolean {
  return !isTurnActive(snapshot) && messagesFromSnapshot(snapshot).length > 0;
}

export function streamOffsetForLiveSubscribe(
  snapshot: GetAgentSessionSnapshotResponse
): string | undefined {
  if (isCommittedSnapshot(snapshot)) {
    return;
  }
  return snapshot.activeRun?.draftOffset ?? snapshot.streamOffset;
}

export function initialMessagesForSession({
  cachedMessages,
  snapshot,
}: {
  cachedMessages: UIMessage[] | undefined;
  snapshot: GetAgentSessionSnapshotResponse;
}): UIMessage[] {
  const snapshotMessages = messagesFromSnapshot(snapshot);
  if (snapshotMessages.length === 0 && cachedMessages?.length) {
    return cachedMessages;
  }
  return snapshotMessages;
}

export function isTurnStatusChunk(
  chunk: StreamChunk,
  status: TurnStatusEvent["status"]
): boolean {
  if (chunk.type !== "CUSTOM" || chunk.name !== TURN_STATUS_EVENT) {
    return false;
  }
  const value = chunk.value as Partial<TurnStatusEvent> | undefined;
  return value?.status === status;
}
