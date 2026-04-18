import { pipeline, Readable } from "node:stream";

import type { FastifyReply, FastifyRequest } from "fastify";

import { durableStreamHeaders } from "../durable-streams/session-stream";

export const DURABLE_STREAM_EXPOSED_HEADERS = [
  "Stream-Next-Offset",
  "Stream-Cursor",
  "Stream-Up-To-Date",
  "Stream-Closed",
  "Stream-Sse-Data-Encoding",
  "Producer-Epoch",
  "Producer-Seq",
  "Producer-Expected-Seq",
  "Producer-Received-Seq",
  "ETag",
] as const;

const EXPOSED_HEADERS_CSV = DURABLE_STREAM_EXPOSED_HEADERS.join(", ");

function getCorsHeaders(request: FastifyRequest): Record<string, string> {
  const origin = request.headers.origin;
  if (!origin) {
    return {};
  }
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Expose-Headers": EXPOSED_HEADERS_CSV,
  };
}

function isExpectedStreamClose(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const code = (error as NodeJS.ErrnoException).code;
  return (
    code === "ABORT_ERR" ||
    code === "ERR_STREAM_PREMATURE_CLOSE" ||
    code === "ERR_STREAM_WRITE_AFTER_END"
  );
}

export interface DurableStreamProxyOptions {
  reply: FastifyReply;
  request: FastifyRequest;
  upstreamUrl: URL;
}

export async function proxyDurableStream({
  request,
  reply,
  upstreamUrl,
}: DurableStreamProxyOptions): Promise<void> {
  const incomingUrl = new URL(
    request.url,
    `http://${request.headers.host ?? "localhost"}`
  );
  for (const [key, value] of incomingUrl.searchParams.entries()) {
    upstreamUrl.searchParams.append(key, value);
  }

  const accept = request.headers.accept;
  const upstreamResponse = await fetch(upstreamUrl, {
    headers: {
      ...(accept ? { Accept: accept } : {}),
      ...durableStreamHeaders(),
    },
  });

  const isSSE = upstreamResponse.headers
    .get("content-type")
    ?.includes("text/event-stream");

  if (isSSE && upstreamResponse.body) {
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(upstreamResponse.status, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      ...getCorsHeaders(request),
    });

    const readable = Readable.fromWeb(upstreamResponse.body);
    raw.on("close", () => {
      readable.unpipe(raw);
      readable.destroy();
    });
    pipeline(readable, raw, (error) => {
      if (error && !isExpectedStreamClose(error)) {
        request.log.warn({ err: error }, "SSE stream proxy failed");
      }
    });
    return;
  }

  // Buffer JSON bodies through text() — `Readable.fromWeb` was observed to
  // silently drop short bodies like `[]`. `.text()` also auto-decompresses
  // any upstream gzip, so we must strip `content-encoding` below or the
  // browser will re-attempt decoding and fail with ERR_CONTENT_DECODING_FAILED.
  const body = await upstreamResponse.text();
  for (const [key, value] of upstreamResponse.headers.entries()) {
    const lowerKey = key.toLowerCase();
    if (
      lowerKey === "connection" ||
      lowerKey === "transfer-encoding" ||
      lowerKey === "content-length" ||
      lowerKey === "content-encoding" ||
      lowerKey.startsWith("access-control-")
    ) {
      continue;
    }
    reply.header(key, value);
  }
  reply.header("Cache-Control", "no-store");
  for (const [k, v] of Object.entries(getCorsHeaders(request))) {
    reply.header(k, v);
  }
  reply.status(upstreamResponse.status);
  reply.send(body);
}
