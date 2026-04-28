import { createReminderDef } from "@rekn/contracts/tools";

export const createReminderServer = createReminderDef.server((args) => {
  return {
    id: `rem-${crypto.randomUUID().slice(0, 8)}`,
    title: args.title,
    dueAt: args.dueAt ?? new Date(Date.now() + 3_600_000).toISOString(),
    created: true,
  };
});
