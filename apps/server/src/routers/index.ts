import type { RouterClient } from "@orpc/server";

import { protectedProcedure, publicProcedure } from "../middleware/procedure";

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
};

export type AppRouter = typeof appRouter;
export type AppRouterClient = RouterClient<typeof appRouter>;
