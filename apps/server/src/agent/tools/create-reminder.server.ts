import { createReminderDef } from "@rekn/contracts/tools";

import { simulateLatency } from "./simulate-latency";

export const createReminderServer = createReminderDef.server(async (args) => {
  await simulateLatency();
  return {
    id: `rem-${crypto.randomUUID().slice(0, 8)}`,
    title: args.title,
    dueAt: args.dueAt ?? new Date(Date.now() + 3_600_000).toISOString(),
    created: true,
  };
});
