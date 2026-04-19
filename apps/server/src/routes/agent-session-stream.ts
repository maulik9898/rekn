import { AgentSessionIdSchema } from "@rekn/contracts";
import { env } from "@rekn/env/server";
import type { FastifyInstance } from "fastify";

import {
  buildSessionStreamPath,
  ensureSessionStream,
} from "../durable-streams/session-stream";
import { buildDurableStreamUrl } from "../durable-streams/transport";
import { proxyDurableStream } from "./_durable-stream-proxy";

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
      headers: { "Content-Type": "application/json" },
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

      // Ensure before proxying: the client subscribes to the stream on page
      // load, before any message is sent, so the VO's per-turn `ensure-stream`
      // hasn't fired yet — a brand-new session would 404 without this.
      await ensureSessionStream(sessionId.data);

      await proxyDurableStream({
        request,
        reply,
        upstreamUrl: new URL(
          buildDurableStreamUrl(buildSessionStreamPath(sessionId.data))
        ),
      });
    }
  );
}
