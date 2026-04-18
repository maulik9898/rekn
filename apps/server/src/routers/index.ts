import type { RouterClient } from "@orpc/server";
import type { SessionStatus } from "@rekn/contracts";
import { env } from "@rekn/env/server";
import { connect } from "@restatedev/restate-sdk-clients";
import { ensureLifecycleStream } from "../durable-streams/lifecycle-stream";
import logger from "../lib/logger";
import { protectedProcedure, publicProcedure } from "../middleware/procedure";
import type { AgentSession } from "../restate/services/agent-session";

const restate = connect({ url: env.RESTATE_INGRESS_URL });

const AGENT_SESSION = { name: "AgentSession" } as const;

export const appRouter = {
  healthCheck: publicProcedure.healthCheck.handler(() => {
    return "OK" as const;
  }),
  privateData: protectedProcedure.privateData.handler(({ context }) => {
    return {
      message: "This is private",
      user: context.user,
    };
  }),
  getAgentSessionHistory: publicProcedure.getAgentSessionHistory.handler(
    async ({ input }) => {
      const client = restate.objectClient<AgentSession>(
        AGENT_SESSION,
        input.sessionId
      );
      const messages = await client.getHistory();

      return {
        sessionId: input.sessionId,
        messages,
      };
    }
  ),
  sendAgentSessionMessage: publicProcedure.sendAgentSessionMessage.handler(
    async ({ input }) => {
      await restate
        .objectSendClient<AgentSession>(AGENT_SESSION, input.sessionId)
        .message(input);

      return {
        accepted: true as const,
        sessionId: input.sessionId,
      };
    }
  ),
  ensureLifecycleStream: publicProcedure.ensureLifecycleStream.handler(
    async ({ input }) => {
      await ensureLifecycleStream(input.actorId);
      return { ok: true as const };
    }
  ),
  getSessionStatuses: publicProcedure.getSessionStatuses.handler(
    async ({ input }) => {
      // Shared handlers don't acquire the VO lock — fan-out reads run in
      // parallel. A per-id failure (VO never messaged, ingress error) is
      // mapped to `null` and filtered out so a single bad id can't fail
      // the whole batch.
      const settled = await Promise.all(
        input.sessionIds.map((id) => readStatus(id))
      );
      return {
        statuses: settled.filter((s): s is SessionStatus => s !== null),
      };
    }
  ),
};

async function readStatus(id: string): Promise<SessionStatus | null> {
  try {
    return await restate
      .objectClient<AgentSession>(AGENT_SESSION, id)
      .getStatus();
  } catch (err) {
    logger.warn(
      { sessionId: id, err },
      "getSessionStatuses: per-id read failed"
    );
    return null;
  }
}

export type AppRouter = typeof appRouter;
export type AppRouterClient = RouterClient<typeof appRouter>;
