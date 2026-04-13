import type { RouterClient } from "@orpc/server";
import { env } from "@rekn/env/server";

import { protectedProcedure, publicProcedure } from "../middleware/procedure";

async function sendAgentSessionMessageToRestate(input: {
  sessionId: string;
  messageId?: string;
  actorId?: string;
  content: string;
}) {
  const url = new URL(
    `/AgentSession/${encodeURIComponent(input.sessionId)}/message/send`,
    env.RESTATE_INGRESS_URL
  );

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input),
  });

  if (!response.ok) {
    throw new Error(
      `Restate AgentSession enqueue failed: ${response.status} ${response.statusText}`
    );
  }
}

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
  sendAgentSessionMessage: publicProcedure.sendAgentSessionMessage.handler(
    async ({ input }) => {
      await sendAgentSessionMessageToRestate(input);

      return {
        accepted: true as const,
        sessionId: input.sessionId,
      };
    }
  ),
};

export type AppRouter = typeof appRouter;
export type AppRouterClient = RouterClient<typeof appRouter>;
