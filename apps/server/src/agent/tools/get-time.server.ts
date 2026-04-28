import { getTimeDef } from "@rekn/contracts/tools";

export const getTimeServer = getTimeDef.server((args) => {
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
