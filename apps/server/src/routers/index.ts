import type { RouterClient } from "@orpc/server";
import { ORPCError } from "@orpc/server";
import type {
  LifecycleStreamEvent,
  SandboxConfig,
  SessionStatus,
} from "@rekn/contracts";
import { env } from "@rekn/env/server";
import { connect } from "@restatedev/restate-sdk-clients";
import type { StreamChunk } from "@tanstack/ai";
import { agentSession, sandbox } from "@/restate/refs";
import { extractText } from "../agent/lib/utils";
import logger from "../lib/logger";
import { protectedProcedure, publicProcedure } from "../middleware/procedure";
import { pullRealtimeTopic } from "../realtime/pubsub";
import { actorLifecycleTopic, agentSessionTopic } from "../realtime/topics";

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
  getAgentSessionSnapshot: publicProcedure.getAgentSessionSnapshot.handler(
    async ({ input }) => {
      return await agentSession.ingress(restate, input.sessionId).getSnapshot();
    }
  ),
  subscribeAgentSessionStream:
    publicProcedure.subscribeAgentSessionStream.handler(async function* ({
      input,
      lastEventId,
      signal,
    }) {
      yield* pullRealtimeTopic<StreamChunk>({
        restate,
        topic: agentSessionTopic(input.sessionId),
        offset: lastEventId ?? input.offset,
        signal,
      });
    }),
  createAgentSession: publicProcedure.createAgentSession.handler(
    async ({ input }) => {
      let sandboxId: string;
      if (input.sandboxId) {
        const existing = await sandbox
          .ingress(restate, input.sandboxId)
          .getConfig();
        if (!existing) {
          throw new ORPCError("SANDBOX_NOT_FOUND", {
            message: `Sandbox ${input.sandboxId} is not configured.`,
            status: 404,
          });
        }
        sandboxId = input.sandboxId;
      } else {
        // biome-ignore lint/style/noNonNullAssertion: XOR refine guarantees sandboxConfig
        const config: SandboxConfig = input.sandboxConfig!;
        sandboxId = crypto.randomUUID();
        await sandbox.ingress(restate, sandboxId).configure(config);
      }

      const sessionId = crypto.randomUUID();
      await agentSession.ingressSend(restate, sessionId).message({
        kind: "user",
        sessionId,
        actorId: input.actorId,
        sandboxId,
        content: extractText(input.firstMessage),
        messageId: input.firstMessage.id,
      });

      return { sessionId, sandboxId };
    }
  ),
  sendAgentSessionMessage: publicProcedure.sendAgentSessionMessage.handler(
    async ({ input }) => {
      await agentSession.ingressSend(restate, input.sessionId).message(input);

      return {
        accepted: true as const,
        sessionId: input.sessionId,
      };
    }
  ),
  subscribeLifecycleStream: publicProcedure.subscribeLifecycleStream.handler(
    async function* ({ input, lastEventId, signal }) {
      yield* pullRealtimeTopic<LifecycleStreamEvent>({
        restate,
        topic: actorLifecycleTopic(input.actorId),
        offset: lastEventId ?? input.offset,
        signal,
      });
    }
  ),
  getSessionStatuses: publicProcedure.getSessionStatuses.handler(
    async ({ input }) => {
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
    return await agentSession.ingress(restate, id).getStatus();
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
