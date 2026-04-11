import { implement } from "@orpc/server";
import { contract } from "@rekn/contracts";

import type { Context } from "./context";

const os = implement(contract);
export const o = os.$context<Context>();
