import {
  sanitizeChunkForStorage,
  type TanStackChunk,
} from "@durable-streams/tanstack-ai-transport";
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

/**
 * Idempotent PUT that creates the stream on first write. Treats both 201
 * (created) and 409 (already exists) as success; the optional `extraHeaders`
 * carries values like `Stream-TTL` that only apply to specific stream kinds.
 */
export async function ensureStream(
  url: string,
  extraHeaders: Record<string, string> = {}
): Promise<void> {
  const response = await fetch(url, {
    method: "PUT",
    headers: {
      ...durableStreamHeaders(),
      "Content-Type": JSON_CONTENT_TYPE,
      ...extraHeaders,
    },
  });

  if (response.ok || response.status === 409) {
    return;
  }

  throw new Error(
    `Failed to create stream at ${url}: ${response.status} ${response.statusText}`
  );
}

/**
 * POST a pre-serialized JSON array body to the stream. Returns on 2xx or 204.
 * Producer headers (Producer-Id / -Epoch / -Seq) and stream-kind headers
 * (e.g. Stream-TTL) both flow through `extraHeaders`.
 */
export async function appendStreamEvents(
  url: string,
  body: string,
  extraHeaders: Record<string, string> = {}
): Promise<void> {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      ...durableStreamHeaders(),
      "Content-Type": JSON_CONTENT_TYPE,
      ...extraHeaders,
    },
    body,
  });

  if (response.ok || response.status === 204) {
    return;
  }

  const detail = await response.text().catch(() => "");
  throw new Error(
    `Failed to append to ${url}: ${response.status} ${response.statusText}${detail ? ` — ${detail}` : ""}`
  );
}

export function ensureSessionStream(sessionId: string): Promise<void> {
  return ensureStream(sessionStreamUrl(sessionId));
}

function producerHeaders(
  producerId: string,
  producerEpoch: number,
  producerSeq: number
): Record<string, string> {
  return {
    "Producer-Id": producerId,
    "Producer-Epoch": producerEpoch.toString(),
    "Producer-Seq": producerSeq.toString(),
  };
}

export function appendSessionChunk({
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
  return appendStreamEvents(
    sessionStreamUrl(sessionId),
    `[${JSON.stringify(sanitizeChunkForStorage(chunk))}]`,
    producerHeaders(producerId, producerEpoch, producerSeq)
  );
}

export function appendSessionChunkBatch({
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
    return Promise.resolve();
  }
  return appendStreamEvents(
    sessionStreamUrl(sessionId),
    JSON.stringify(chunks.map((c) => sanitizeChunkForStorage(c))),
    producerHeaders(producerId, producerEpoch, producerSeq)
  );
}
