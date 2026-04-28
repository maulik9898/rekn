import { getWeatherDef } from "@rekn/contracts/tools";

export const getWeatherServer = getWeatherDef.server((args) => {
  return {
    city: args.city,
    condition: "sunny",
    temperatureCelsius: 24,
  };
});
