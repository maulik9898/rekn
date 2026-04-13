import { unitConvertDef } from "@rekn/contracts/tools";

import { simulateLatency } from "./simulate-latency";

const CONVERSIONS: Record<string, Record<string, (v: number) => number>> = {
  km: { miles: (v) => v * 0.621_371, m: (v) => v * 1000 },
  miles: { km: (v) => v * 1.609_34, m: (v) => v * 1609.34 },
  m: {
    km: (v) => v / 1000,
    miles: (v) => v * 0.000_621_371,
    ft: (v) => v * 3.280_84,
  },
  ft: { m: (v) => v * 0.3048, km: (v) => v * 0.000_304_8 },
  kg: { lb: (v) => v * 2.204_62, g: (v) => v * 1000 },
  lb: { kg: (v) => v * 0.453_592, g: (v) => v * 453.592 },
  g: { kg: (v) => v / 1000, lb: (v) => v * 0.002_204_62 },
  celsius: { fahrenheit: (v) => v * 1.8 + 32, kelvin: (v) => v + 273.15 },
  fahrenheit: {
    celsius: (v) => (v - 32) / 1.8,
    kelvin: (v) => (v - 32) / 1.8 + 273.15,
  },
  kelvin: {
    celsius: (v) => v - 273.15,
    fahrenheit: (v) => (v - 273.15) * 1.8 + 32,
  },
  usd: { eur: (v) => v * 0.92, gbp: (v) => v * 0.79, jpy: (v) => v * 149.5 },
  eur: { usd: (v) => v * 1.087, gbp: (v) => v * 0.858, jpy: (v) => v * 162.5 },
  gbp: { usd: (v) => v * 1.266, eur: (v) => v * 1.166, jpy: (v) => v * 189.3 },
};

export const unitConvertServer = unitConvertDef.server(async (args) => {
  await simulateLatency();
  const from = args.from.toLowerCase();
  const to = args.to.toLowerCase();
  const converter = CONVERSIONS[from]?.[to];
  const result = converter ? converter(args.value) : args.value;

  return {
    value: args.value,
    from: args.from,
    to: args.to,
    result: Math.round(result * 1000) / 1000,
  };
});
