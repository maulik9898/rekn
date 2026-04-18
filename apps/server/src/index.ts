import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import v8 from "node:v8";

import fastifyCors from "@fastify/cors";
import { LoggingHandlerPlugin } from "@orpc/experimental-pino";
import { OpenAPIHandler } from "@orpc/openapi/node";
import { OpenAPIReferencePlugin } from "@orpc/openapi/plugins";
import { RPCHandler } from "@orpc/server/node";
import { CORSPlugin } from "@orpc/server/plugins";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";
import { auth } from "@rekn/auth";
import { env } from "@rekn/env/server";
import Fastify from "fastify";

import { startLocalDurableStreamServer } from "./durable-streams/local-server";
import { createContext } from "./lib/context";
import logger, { envToLogger } from "./lib/logger";
import { createRestateServer } from "./restate/server";
import { appRouter } from "./routers";
import { DURABLE_STREAM_EXPOSED_HEADERS } from "./routes/_durable-stream-proxy";
import { registerAgentSessionStreamRoutes } from "./routes/agent-session-stream";
import { registerLifecycleStreamRoutes } from "./routes/lifecycle-stream";

const baseCorsConfig = {
  origin: env.CORS_ORIGIN,
  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
  allowedHeaders: [
    "Content-Type",
    "Authorization",
    "X-Requested-With",
    "X-Request-Id",
  ],
  // Without exposing Durable Streams headers the browser can't advance
  // past offset=-1 and long-polls in a tight loop.
  exposedHeaders: [...DURABLE_STREAM_EXPOSED_HEADERS],
  credentials: true,
  maxAge: 86_400,
};

const rpcHandler = new RPCHandler(appRouter, {
  plugins: [
    new CORSPlugin({
      origin: env.CORS_ORIGIN,
      credentials: true,
      allowHeaders: ["Content-Type", "Authorization", "X-Request-Id"],
    }),
    new LoggingHandlerPlugin({
      logger,
      generateId: () => randomUUID(),
      logRequestResponse: true,
      logRequestAbort: true,
    }),
  ],
});

const apiHandler = new OpenAPIHandler(appRouter, {
  plugins: [
    new OpenAPIReferencePlugin({
      schemaConverters: [new ZodToJsonSchemaConverter()],
      docsPath: "/docs",
    }),
    new LoggingHandlerPlugin({
      logger,
      generateId: () => randomUUID(),
      logRequestResponse: true,
      logRequestAbort: true,
    }),
  ],
});

type NodeEnv = "development" | "production" | "test";

const fastify = Fastify({
  logger: envToLogger[env.NODE_ENV as NodeEnv] ?? true,
  requestIdHeader: "x-request-id",
  genReqId: (req) => (req.headers["x-request-id"] as string) ?? randomUUID(),
  serverFactory: (fastifyHandler) => {
    const server = createServer(async (req, res) => {
      const { matched: rpcMatched } = await rpcHandler.handle(req, res, {
        context: createContext(req.headers),
        prefix: "/rpc",
      });

      if (rpcMatched) {
        return;
      }

      const { matched: apiMatched } = await apiHandler.handle(req, res, {
        context: createContext(req.headers),
        prefix: "/api",
      });

      if (apiMatched) {
        return;
      }

      fastifyHandler(req, res);
    });

    return server;
  },
});

await startLocalDurableStreamServer();

fastify.register(fastifyCors, baseCorsConfig);
registerAgentSessionStreamRoutes(fastify);
registerLifecycleStreamRoutes(fastify);

fastify.route({
  method: ["GET", "POST"],
  url: "/api/auth/*",
  async handler(request, reply) {
    try {
      const url = new URL(request.url, `http://${request.headers.host}`);
      const headers = new Headers();
      for (const [key, value] of Object.entries(request.headers)) {
        if (value) {
          headers.append(key, value.toString());
        }
      }
      const req = new Request(url.toString(), {
        method: request.method,
        headers,
        body: request.body ? JSON.stringify(request.body) : undefined,
      });
      const response = await auth.handler(req);
      reply.status(response.status);
      for (const [key, value] of response.headers.entries()) {
        reply.header(key, value);
      }
      reply.send(response.body ? await response.text() : null);
    } catch (error) {
      fastify.log.error({ err: error }, "Authentication error");
      reply.status(500).send({
        error: "Internal authentication error",
        code: "AUTH_FAILURE",
      });
    }
  },
});

fastify.get("/", () => {
  return "OK";
});

// Temporary probe — strip once the OOM investigation is closed.
fastify.get("/debug/memory", () => {
  const m = process.memoryUsage();
  const mb = (n: number) => Math.round(n / 1024 / 1024);
  return {
    heapUsed_mb: mb(m.heapUsed),
    heapTotal_mb: mb(m.heapTotal),
    rss_mb: mb(m.rss),
    external_mb: mb(m.external),
    arrayBuffers_mb: mb(m.arrayBuffers),
  };
});

// Temporary — strip once the OOM investigation is closed.
// `kill -USR2 <pid>` to capture a heap snapshot on demand.
process.on("SIGUSR2", () => {
  const path = v8.writeHeapSnapshot();
  logger.info({ path }, "heap snapshot written");
});

fastify.listen({ port: env.PORT, host: env.HOST }, (err) => {
  if (err) {
    fastify.log.error(err);
    process.exit(1);
  }
  logger.info(`Server running on ${env.HOST}:${env.PORT}`);
});

// Restate handler server — separate port, called by Restate server only
createRestateServer().listen(env.RESTATE_PORT, env.HOST, () => {
  logger.info(`Restate handlers on ${env.HOST}:${env.RESTATE_PORT}`);
});
