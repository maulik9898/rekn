import type { Server } from "node:http";
import { createServer } from "node:http";

import { restateHandler } from "./endpoint";

/**
 * Creates a Node.js HTTP server that bridges to Restate's Fetch API handler.
 * This server is called by the Restate server only — never exposed to the internet.
 */
export function createRestateServer(): Server {
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    const body =
      req.method !== "GET" && req.method !== "HEAD"
        ? await new Promise<Buffer>((resolve, reject) => {
            const chunks: Buffer[] = [];
            req.on("data", (chunk: Buffer) => chunks.push(chunk));
            req.on("end", () => resolve(Buffer.concat(chunks)));
            req.on("error", reject);
          })
        : undefined;

    const webReq = new Request(url.toString(), {
      method: req.method,
      headers: req.headers as Record<string, string>,
      body,
    });

    const webResp = await restateHandler(webReq);

    res.writeHead(
      webResp.status,
      Object.fromEntries(webResp.headers.entries())
    );
    const buf = await webResp.arrayBuffer();
    res.end(Buffer.from(buf));
  });
}
