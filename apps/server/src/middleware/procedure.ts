import { getLogger } from "@orpc/experimental-pino";
import { ORPCError } from "@orpc/server";
import { auth } from "@rekn/auth";

import { o } from "../lib/orpc";

export const publicProcedure = o;

const authMiddleware = o.middleware(async ({ context, next }) => {
  const sessionData = await auth.api.getSession({
    headers: context.headers,
  });

  if (!(sessionData?.session && sessionData?.user)) {
    throw new ORPCError("UNAUTHORIZED");
  }

  const logger = getLogger(context);
  const enrichedLogger = logger?.child({
    userId: sessionData.user.id,
    sessionId: sessionData.session.id,
  });

  return await next({
    context: {
      session: sessionData.session,
      user: sessionData.user,
      logger: enrichedLogger,
    },
  });
});

export const protectedProcedure = publicProcedure.use(authMiddleware);
