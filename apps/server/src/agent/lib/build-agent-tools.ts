import type * as restate from "@restatedev/restate-sdk";
import type { ServerTool } from "@tanstack/ai";
import { codeModeToolNames, serverTools } from "../tools";
import { buildCodeModeTools } from "./code-mode";
import { createRestateToolProxies } from "./restate-tool-proxies";

export interface AgentTools {
  codeModeSystemPrompt: string;
  tools: ServerTool[];
}

export function buildAgentTools(ctx: restate.ObjectContext): AgentTools {
  const codeModeToolNameSet = new Set<string>(codeModeToolNames);
  const codeModeSourceTools = serverTools.filter((tool) =>
    codeModeToolNameSet.has(tool.name)
  );
  const directSourceTools = serverTools.filter(
    (tool) => !codeModeToolNameSet.has(tool.name)
  );

  const restateDirectTools = createRestateToolProxies(ctx, directSourceTools);
  const restateCodeModeTools = createRestateToolProxies(
    ctx,
    codeModeSourceTools
  );

  const { tool: codeModeTool, systemPrompt: codeModeSystemPrompt } =
    buildCodeModeTools(restateCodeModeTools);

  return {
    tools: [codeModeTool, ...restateDirectTools],
    codeModeSystemPrompt,
  };
}
