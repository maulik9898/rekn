import {
  sanitizeChunkForStorage,
  type TanStackChunk,
} from "@durable-streams/tanstack-ai-transport";
import type { AgentSessionStreamEvent } from "@rekn/contracts";
import { env } from "@rekn/env/server";

/**
 * Raw fetch-based durable stream operations.
 *
 * We bypass the @durable-streams/client library entirely because it uses
 * internal async patterns (fastq, setTimeout) that are incompatible with
 * Restate's deterministic execution runtime. Raw fetch works perfectly
 * inside Restate handlers.
 */

const JSON_CONTENT_TYPE = "application/json";

export function buildSessionStreamPath(sessionId: string): string {
  return `sessions/${sessionId}`;
}

export function buildDurableStreamUrl(streamPath: string): string {
  const baseUrl = env.DURABLE_STREAMS_URL.endsWith("/")
    ? env.DURABLE_STREAMS_URL
    : `${env.DURABLE_STREAMS_URL}/`;
  return new URL(streamPath, baseUrl).toString();
}

export function durableStreamHeaders(): Record<string, string> {
  if (!env.DURABLE_STREAMS_TOKEN) {
    return {};
  }

  return {
    Authorization: `Bearer ${env.DURABLE_STREAMS_TOKEN}`,
  };
}

function sessionStreamUrl(sessionId: string): string {
  return buildDurableStreamUrl(buildSessionStreamPath(sessionId));
}

export async function ensureSessionStream(sessionId: string): Promise<void> {
  const response = await fetch(sessionStreamUrl(sessionId), {
    method: "PUT",
    headers: {
      ...durableStreamHeaders(),
      "Content-Type": JSON_CONTENT_TYPE,
    },
  });

  // 201 = created, 409 = already exists — both are fine
  if (response.ok || response.status === 409) {
    return;
  }

  throw new Error(
    `Failed to create session stream: ${response.status} ${response.statusText}`
  );
}

export async function appendSessionEvent(
  sessionId: string,
  event: AgentSessionStreamEvent
): Promise<void> {
  const response = await fetch(sessionStreamUrl(sessionId), {
    method: "POST",
    headers: {
      ...durableStreamHeaders(),
      "Content-Type": JSON_CONTENT_TYPE,
    },
    body: `[${JSON.stringify(event)}]`,
  });

  if (!response.ok) {
    throw new Error(
      `Failed to append session event: ${response.status} ${response.statusText}`
    );
  }
}

export async function appendSessionChunk({
  sessionId,
  chunk,
  producerId,
  producerEpoch,
  producerSeq,
}: {
  sessionId: string;
  chunk: TanStackChunk;
  producerId: string;
  producerEpoch: number;
  producerSeq: number;
}): Promise<void> {
  const response = await fetch(sessionStreamUrl(sessionId), {
    method: "POST",
    headers: {
      ...durableStreamHeaders(),
      "Content-Type": JSON_CONTENT_TYPE,
      "Producer-Id": producerId,
      "Producer-Epoch": producerEpoch.toString(),
      "Producer-Seq": producerSeq.toString(),
    },
    body: `[${JSON.stringify(sanitizeChunkForStorage(chunk))}]`,
  });

  if (response.ok || response.status === 204) {
    return;
  }

  throw new Error(
    `Failed to append session chunk: ${response.status} ${response.statusText}`
  );
}

export async function appendSessionChunkBatch({
  sessionId,
  chunks,
  producerId,
  producerEpoch,
  producerSeq,
}: {
  sessionId: string;
  chunks: TanStackChunk[];
  producerId: string;
  producerEpoch: number;
  producerSeq: number;
}): Promise<void> {
  if (chunks.length === 0) {
    return;
  }

  const body = JSON.stringify(chunks.map((c) => sanitizeChunkForStorage(c)));
  const response = await fetch(sessionStreamUrl(sessionId), {
    method: "POST",
    headers: {
      ...durableStreamHeaders(),
      "Content-Type": JSON_CONTENT_TYPE,
      "Producer-Id": producerId,
      "Producer-Epoch": producerEpoch.toString(),
      "Producer-Seq": producerSeq.toString(),
    },
    body,
  });

  if (response.ok || response.status === 204) {
    return;
  }

  throw new Error(
    `Failed to append session chunk batch: ${response.status} ${response.statusText}`
  );
}
