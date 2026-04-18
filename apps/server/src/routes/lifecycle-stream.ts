import { ActorIdSchema } from "@rekn/contracts";
import type { FastifyInstance } from "fastify";

import { buildLifecycleStreamPath } from "../durable-streams/lifecycle-stream";
import { buildDurableStreamUrl } from "../durable-streams/session-stream";
import { proxyDurableStream } from "./_durable-stream-proxy";

export function registerLifecycleStreamRoutes(fastify: FastifyInstance) {
  fastify.get<{ Params: { actorId: string } }>(
    "/api/actors/:actorId/lifecycle-stream",
    async (request, reply) => {
      const actorId = ActorIdSchema.safeParse(request.params.actorId);
      if (!actorId.success) {
        reply.status(400).send({ error: "Invalid actor id" });
        return;
      }

      // Stream creation is handled by the `ensureLifecycleStream` oRPC call
      // the client makes before subscribing, and by the VO on every turn.
      // No need to re-ensure on every SSE connect/reconnect here.
      await proxyDurableStream({
        request,
        reply,
        upstreamUrl: new URL(
          buildDurableStreamUrl(buildLifecycleStreamPath(actorId.data))
        ),
      });
    }
  );
}
