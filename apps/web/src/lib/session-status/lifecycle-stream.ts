import { stream } from "@durable-streams/client";
import type { SessionStatus } from "@rekn/contracts";

// State Protocol envelope written by `lifecycleSchema.sessions.upsert(...)`
// on the server.
interface LifecycleEvent {
  headers: { txid: string; operation: "upsert" };
  key: string;
  type: "session";
  value: SessionStatus;
}

export interface SubscribeOptions {
  onStatus: (status: SessionStatus) => void;
  signal: AbortSignal;
  url: string;
}

export async function subscribeToLifecycleStream({
  url,
  onStatus,
  signal,
}: SubscribeOptions): Promise<() => void> {
  try {
    const response = await stream<LifecycleEvent>({
      url,
      live: true,
      signal,
      // Prefer SSE: one persistent connection collapses the per-event round
      // trips we'd otherwise see during subagent bursts (2 events/turn × many
      // subagents = hundreds of long-poll requests per second).
      sseResilience: { minConnectionDuration: 1000, maxShortConnections: 3 },
      backoffOptions: { initialDelay: 500, maxDelay: 10_000, multiplier: 2 },
    });

    return response.subscribeJson((batch) => {
      for (const event of batch.items) {
        if (event.type === "session" && event.headers.operation === "upsert") {
          onStatus(event.value);
        }
      }
    });
  } catch (err) {
    if (!signal.aborted) {
      console.error("[session-status] lifecycle stream connect failed", err);
    }
    return () => undefined;
  }
}
