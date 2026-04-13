import { getTimeDef } from "@rekn/contracts/tools";

import { simulateLatency } from "./simulate-latency";

export const getTimeServer = getTimeDef.server(async (args, context) => {
  console.log("context ", context);
  await simulateLatency();
  const now = new Date();
  const datetime = now.toLocaleString("en-US", {
    timeZone: args.timezone,
    dateStyle: "full",
    timeStyle: "long",
  });

  return {
    timezone: args.timezone,
    datetime,
    unix: Math.floor(now.getTime() / 1000),
  };
});
