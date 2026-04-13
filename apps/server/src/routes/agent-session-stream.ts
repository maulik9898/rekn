import { pipeline, Readable } from "node:stream";

import { AgentSessionIdSchema } from "@rekn/contracts";
import { env } from "@rekn/env/server";
import type { FastifyInstance, FastifyRequest } from "fastify";

import {
  buildDurableStreamUrl,
  buildSessionStreamPath,
  durableStreamHeaders,
  ensureSessionStream,
} from "../durable-streams/session-stream";

function getCorsHeaders(request: FastifyRequest): Record<string, string> {
  const origin = request.headers.origin;
  if (!origin) {
    return {};
  }
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Credentials": "true",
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

export function registerAgentSessionStreamRoutes(fastify: FastifyInstance) {
  fastify.post<{
    Params: { sessionId: string };
    Body: unknown;
  }>("/api/agent-sessions/:sessionId/message", async (request, reply) => {
    const sessionId = AgentSessionIdSchema.safeParse(request.params.sessionId);

    if (!sessionId.success) {
      reply.status(400).send({ error: "Invalid session id" });
      return;
    }

    const url = new URL(
      `/AgentSession/${encodeURIComponent(sessionId.data)}/message/send`,
      env.RESTATE_INGRESS_URL
    );

    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(request.body ?? {}),
    });

    if (!response.ok) {
      reply.status(502).send({
        error: `Restate AgentSession enqueue failed: ${response.status} ${response.statusText}`,
      });
      return;
    }

    reply.status(202).send({ accepted: true, sessionId: sessionId.data });
  });

  fastify.get<{ Params: { sessionId: string } }>(
    "/api/agent-sessions/:sessionId/stream",
    async (request, reply) => {
      const sessionId = AgentSessionIdSchema.safeParse(
        request.params.sessionId
      );

      if (!sessionId.success) {
        reply.status(400).send({ error: "Invalid session id" });
        return;
      }

      const incomingUrl = new URL(
        request.url,
        `http://${request.headers.host ?? "localhost"}`
      );
      await ensureSessionStream(sessionId.data);

      const upstreamUrl = new URL(
        buildDurableStreamUrl(buildSessionStreamPath(sessionId.data))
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
        // SSE: hijack the raw socket so Fastify doesn't buffer the response.
        reply.hijack();
        const raw = reply.raw;

        const headers: Record<string, string> = {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
          ...getCorsHeaders(request),
        };

        raw.writeHead(upstreamResponse.status, headers);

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

      // Non-SSE: normal proxy pass-through (initial JSON snapshot, etc.)
      for (const [key, value] of upstreamResponse.headers.entries()) {
        const lowerKey = key.toLowerCase();
        if (
          lowerKey === "connection" ||
          lowerKey === "transfer-encoding" ||
          lowerKey.startsWith("access-control-")
        ) {
          continue;
        }
        reply.header(key, value);
      }

      reply.header("Cache-Control", "no-store");
      reply.status(upstreamResponse.status);

      for (const [k, v] of Object.entries(getCorsHeaders(request))) {
        reply.header(k, v);
      }

      if (!upstreamResponse.body) {
        reply.send();
        return;
      }

      const readable = Readable.fromWeb(upstreamResponse.body);
      request.raw.on("close", () => readable.destroy());
      reply.send(readable);
    }
  );
}
