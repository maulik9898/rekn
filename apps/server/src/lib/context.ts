import { randomUUID } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";

import {
  CONTEXT_LOGGER_SYMBOL,
  type LoggerContext,
} from "@orpc/experimental-pino";

import logger from "./logger";

export function createContext(headers: IncomingHttpHeaders): Context {
  const reqId = (headers["x-request-id"] as string) ?? randomUUID();

  const webHeaders = new Headers();
  for (const [key, value] of Object.entries(headers)) {
    if (value) {
      webHeaders.set(key, Array.isArray(value) ? value.join(", ") : value);
    }
  }

  return {
    reqId,
    headers: webHeaders,
    [CONTEXT_LOGGER_SYMBOL]: logger.child({ reqId }),
  };
}

export interface Context extends LoggerContext {
  headers: Headers;
  reqId: string;
}
