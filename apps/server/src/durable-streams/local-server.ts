import { DurableStreamTestServer } from "@durable-streams/server";
import { env } from "@rekn/env/server";

import logger from "../lib/logger";

let localDurableStreamServer: DurableStreamTestServer | undefined;

export async function startLocalDurableStreamServer(): Promise<void> {
  if (!env.DURABLE_STREAMS_IN_MEMORY || localDurableStreamServer) {
    return;
  }

  localDurableStreamServer = new DurableStreamTestServer({
    host: env.DURABLE_STREAMS_HOST,
    port: env.DURABLE_STREAMS_PORT,
    dataDir: "./data/streams",
  });

  try {
    const url = await localDurableStreamServer.start();
    logger.info(`In-memory Durable Streams server running at ${url}`);
  } catch (error) {
    localDurableStreamServer = undefined;

    if (
      error instanceof Error &&
      (error as NodeJS.ErrnoException).code === "EADDRINUSE"
    ) {
      logger.warn(
        `Durable Streams port ${env.DURABLE_STREAMS_PORT.toString()} is already in use; assuming an existing local stream server`
      );
      return;
    }

    throw error;
  }
}
