import type { ServerTool } from "@tanstack/ai";

export const SYSTEM_TOOL_BRAND = Symbol.for("rekn.systemTool");

export type SystemTool = ServerTool & { readonly [SYSTEM_TOOL_BRAND]: true };

export function markSystemTool<T extends ServerTool>(tool: T): SystemTool {
  return Object.assign(tool, { [SYSTEM_TOOL_BRAND]: true as const });
}
