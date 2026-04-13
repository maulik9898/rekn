import type { ServerTool } from "@tanstack/ai";
import { createCodeMode } from "@tanstack/ai-code-mode";
import { createNodeIsolateDriver } from "@tanstack/ai-isolate-node";

const driver = createNodeIsolateDriver();

export function buildCodeModeTools(tools: readonly ServerTool[]) {
  return createCodeMode({ driver, tools: [...tools] });
}
