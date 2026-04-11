import { env } from "@rekn/env/server";
import pino from "pino";

type NodeEnv = "development" | "production" | "test";

const DEFAULT_LEVELS: Record<NodeEnv, string> = {
  development: "debug",
  production: "info",
  test: "silent",
};

function getLogLevel(): string {
  return env.LOG_LEVEL ?? DEFAULT_LEVELS[env.NODE_ENV as NodeEnv] ?? "info";
}

export const envToLogger = {
  development: {
    level: getLogLevel(),
    transport: {
      target: "pino-pretty",
      options: {
        translateTime: "HH:MM:ss Z",
        ignore: "pid,hostname",
        colorize: true,
      },
    },
  },
  production: {
    level: getLogLevel(),
  },
  test: false,
} as const;

const loggerConfig = envToLogger[env.NODE_ENV as NodeEnv];

const logger = pino(
  loggerConfig === false
    ? { level: "silent" }
    : (loggerConfig as pino.LoggerOptions)
);

export default logger;
