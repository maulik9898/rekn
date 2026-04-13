import type { RouterClient } from "@orpc/server";
import { env } from "@rekn/env/server";
import { connect } from "@restatedev/restate-sdk-clients";
import { protectedProcedure, publicProcedure } from "../middleware/procedure";
import type { AgentSession } from "../restate/services/agent-session";

const restate = connect({ url: env.RESTATE_INGRESS_URL });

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
        { name: "AgentSession" },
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
        .objectSendClient<AgentSession>(
          { name: "AgentSession" },
          input.sessionId
        )
        .message(input);

      return {
        accepted: true as const,
        sessionId: input.sessionId,
      };
    }
  ),
};

export type AppRouter = typeof appRouter;
export type AppRouterClient = RouterClient<typeof appRouter>;
