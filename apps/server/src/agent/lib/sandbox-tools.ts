import {
  deleteFileDef,
  execDef,
  mkdirDef,
  readdirDef,
  readFileDef,
  writeFileDef,
} from "@rekn/contracts/tools";
import { sandbox } from "@/restate/refs";
import type { AgentSessionCtx } from "../../restate/services/agent-session";
import { markSystemTool, type SystemTool } from "./system-tool-brand";

export function createSandboxTools(
  ctx: AgentSessionCtx,
  sandboxId: string | undefined
): SystemTool[] {
  if (!sandboxId) {
    return [];
  }

  const sb = sandbox.client(ctx, sandboxId);

  return [
    markSystemTool(readFileDef.server((args) => sb.readFile(args))),
    markSystemTool(writeFileDef.server((args) => sb.writeFile(args))),
    markSystemTool(readdirDef.server((args) => sb.readdir(args))),
    markSystemTool(mkdirDef.server((args) => sb.mkdir(args))),
    markSystemTool(deleteFileDef.server((args) => sb.deleteFile(args))),
    markSystemTool(execDef.server((args) => sb.exec(args))),
  ];
}
