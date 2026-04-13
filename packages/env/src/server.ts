import "dotenv/config";
import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

const rawEnv = createEnv({
  server: {
    DATABASE_URL: z.string().min(1),
    BETTER_AUTH_SECRET: z.string().min(32),
    BETTER_AUTH_URL: z.url(),
    CORS_ORIGIN: z
      .string()
      .min(1)
      .transform((val) => val.split(",").map((origin) => origin.trim())),
    ANTHROPIC_API_KEY: z.string().min(1),
    ANTHROPIC_BASE_URL: z.url().optional(),
    DURABLE_STREAMS_URL: z.url().optional(),
    DURABLE_STREAMS_TOKEN: z.string().default(""),
    DURABLE_STREAMS_IN_MEMORY: z
      .enum(["true", "false"])
      .default("true")
      .transform((value) => value === "true"),
    DURABLE_STREAMS_HOST: z.string().default("127.0.0.1"),
    DURABLE_STREAMS_PORT: z.coerce.number().default(4437),
    RESTATE_ADMIN_URL: z.url().default("http://localhost:9070"),
    RESTATE_INGRESS_URL: z.url().default("http://localhost:8080"),
    HOST: z.string().default("0.0.0.0"),
    PORT: z.coerce.number().default(3000),
    RESTATE_PORT: z.coerce.number().default(9080),
    LOG_LEVEL: z
      .enum(["trace", "debug", "info", "warn", "error", "fatal", "silent"])
      .optional(),
    NODE_ENV: z
      .enum(["development", "production", "test"])
      .default("development"),
  },
  runtimeEnv: process.env,
  emptyStringAsUndefined: true,
});

// When DURABLE_STREAMS_IN_MEMORY is true, ignore DURABLE_STREAMS_URL and
// point at the local in-memory server. This prevents accidentally writing
// to a remote cloud stream when local development is intended.
export const env = {
  ...rawEnv,
  DURABLE_STREAMS_URL: rawEnv.DURABLE_STREAMS_IN_MEMORY
    ? `http://${rawEnv.DURABLE_STREAMS_HOST}:${rawEnv.DURABLE_STREAMS_PORT.toString()}`
    : (rawEnv.DURABLE_STREAMS_URL ??
      `http://${rawEnv.DURABLE_STREAMS_HOST}:${rawEnv.DURABLE_STREAMS_PORT.toString()}`),
};
