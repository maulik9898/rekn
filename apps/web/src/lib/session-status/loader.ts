import type { SessionStatus } from "@rekn/contracts";

import type { client as orpcClient } from "@/utils/orpc";

type OrpcClient = typeof orpcClient;

interface Subscriber {
  reject: (err: unknown) => void;
  resolve: (status: SessionStatus | null) => void;
}

/**
 * Coalesces per-id `load()` calls made within a microtask into a single batch
 * RPC. Multiple cards mounting in the same render flush together; a card that
 * mounts a microtask later pays one more round trip but never blocks peers.
 */
export class SessionStatusLoader {
  private readonly client: OrpcClient;
  private pending = new Map<string, Subscriber[]>();
  private flushScheduled = false;

  constructor(client: OrpcClient) {
    this.client = client;
  }

  load(sessionId: string): Promise<SessionStatus | null> {
    return new Promise((resolve, reject) => {
      const queue = this.pending.get(sessionId);
      if (queue) {
        queue.push({ resolve, reject });
      } else {
        this.pending.set(sessionId, [{ resolve, reject }]);
      }
      this.scheduleFlush();
    });
  }

  private scheduleFlush(): void {
    if (this.flushScheduled) {
      return;
    }
    this.flushScheduled = true;
    queueMicrotask(() => {
      this.flush().catch(() => {
        // flush() owns its own error dispatch; the catch here only prevents
        // an unhandled-rejection from bubbling out of the microtask.
      });
    });
  }

  private async flush(): Promise<void> {
    const batch = this.pending;
    this.pending = new Map();
    this.flushScheduled = false;

    if (batch.size === 0) {
      return;
    }

    const sessionIds = Array.from(batch.keys());
    try {
      const { statuses } = await this.client.getSessionStatuses({ sessionIds });
      const byId = new Map(statuses.map((s) => [s.id, s]));
      for (const [id, subscribers] of batch) {
        const status = byId.get(id) ?? null;
        for (const sub of subscribers) {
          sub.resolve(status);
        }
      }
    } catch (err) {
      for (const subscribers of batch.values()) {
        for (const sub of subscribers) {
          sub.reject(err);
        }
      }
    }
  }
}
