import { rollDiceDef } from "@rekn/contracts/tools";

import { simulateLatency } from "./simulate-latency";

export const rollDiceServer = rollDiceDef.server(async (args, context) => {
  console.log("context ", context);
  await simulateLatency();
  const sides = args.sides ?? 6;
  const count = args.count ?? 1;
  const rolls = Array.from(
    { length: count },
    () => Math.floor(Math.random() * sides) + 1
  );
  return {
    rolls,
    total: rolls.reduce((sum, r) => sum + r, 0),
  };
});
