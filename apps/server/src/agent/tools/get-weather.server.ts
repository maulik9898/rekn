import { getWeatherDef } from "@rekn/contracts/tools";

import { simulateLatency } from "./simulate-latency";

export const getWeatherServer = getWeatherDef.server(async (args) => {
  await simulateLatency();
  return {
    city: args.city,
    condition: "sunny",
    temperatureCelsius: 24,
  };
});
