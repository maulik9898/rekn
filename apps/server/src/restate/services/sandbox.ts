/** Sandbox Virtual Object — keyed by sandboxId. Multiple sessions can share one. */

import {
  type CommandResult,
  DirectoryNotFoundError,
  type FileEntry,
  FileExistsError,
  FileNotFoundError,
  IsDirectoryError,
  LocalFilesystem,
  LocalSandbox,
  NotDirectoryError,
  PermissionError,
  Workspace,
  type WorkspaceFilesystem,
} from "@mastra/core/workspace";
import { E2BSandbox } from "@mastra/e2b";
import type { SandboxConfig } from "@rekn/contracts";
import * as restate from "@restatedev/restate-sdk";
import { SANDBOX } from "../refs";

const DEFAULT_E2B_TIMEOUT_MS = 60 * 60 * 1000; // 1h
const DEFAULT_E2B_TEMPLATE = "base";

export interface SandboxState {
  /** Provider + provider-specific config. Written once by `configure`. */
  config: SandboxConfig;
}

type SandboxSharedCtx = restate.ObjectSharedContext<SandboxState>;
type SandboxCtx = restate.ObjectContext<SandboxState>;

async function openWorkspace(
  key: string,
  config: SandboxConfig
): Promise<Workspace> {
  const workspaceId = `rekn-${key}`;
  let workspace: Workspace;
  if (config.provider === "e2b") {
    workspace = new Workspace({
      id: workspaceId,
      sandbox: new E2BSandbox({
        id: workspaceId,
        template: config.template ?? DEFAULT_E2B_TEMPLATE,
        timeout: DEFAULT_E2B_TIMEOUT_MS,
      }),
    });
    await workspace.init();
    const e2bSandbox = workspace.sandbox as unknown as {
      e2b?: { setTimeout?: (ms: number) => Promise<void> | void };
    };
    if (e2bSandbox.e2b?.setTimeout) {
      await e2bSandbox.e2b.setTimeout(DEFAULT_E2B_TIMEOUT_MS);
    }
  } else {
    workspace = new Workspace({
      id: workspaceId,
      filesystem: new LocalFilesystem({
        id: workspaceId,
        basePath: config.workspaceRoot,
      }),
      sandbox: new LocalSandbox({
        id: workspaceId,
        workingDirectory: config.workspaceRoot,
      }),
    });
    await workspace.init();
  }
  return workspace;
}

function requireFilesystem(
  workspace: Workspace,
  config: SandboxConfig
): WorkspaceFilesystem {
  const fs = workspace.filesystem;
  if (!fs) {
    throw new restate.TerminalError(
      `Sandbox provider ${config.provider} does not expose a filesystem.`,
      { errorCode: 501 }
    );
  }
  return fs;
}

// Map FS errors → TerminalError so Restate won't retry user-input failures.
async function runFs<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (
      err instanceof FileNotFoundError ||
      err instanceof DirectoryNotFoundError
    ) {
      throw new restate.TerminalError((err as Error).message, {
        errorCode: 404,
      });
    }
    if (err instanceof FileExistsError) {
      throw new restate.TerminalError((err as Error).message, {
        errorCode: 409,
      });
    }
    if (err instanceof IsDirectoryError || err instanceof NotDirectoryError) {
      throw new restate.TerminalError((err as Error).message, {
        errorCode: 400,
      });
    }
    if (err instanceof PermissionError) {
      throw new restate.TerminalError((err as Error).message, {
        errorCode: 403,
      });
    }
    throw err;
  }
}

async function requireConfig(
  ctx: SandboxSharedCtx | SandboxCtx
): Promise<SandboxConfig> {
  const config = await ctx.get("config");
  if (!config) {
    throw new restate.TerminalError(
      `Sandbox ${ctx.key} has not been configured. Call \`configure\` first.`,
      { errorCode: 400 }
    );
  }
  return config;
}

async function withConfiguredWorkspace(
  key: string,
  config: SandboxConfig,
  fn: (workspace: Workspace, config: SandboxConfig) => Promise<unknown>
) {
  const workspace = await openWorkspace(key, config);
  return fn(workspace, config);
}

function withConfiguredFilesystem(
  workspace: Workspace,
  config: SandboxConfig,
  fn: (fs: WorkspaceFilesystem) => Promise<unknown>
) {
  const fs = requireFilesystem(workspace, config);
  return fn(fs);
}

export const sandbox = restate.object({
  name: SANDBOX.name,
  handlers: {
    configure: restate.handlers.object.exclusive(
      async (ctx: SandboxCtx, config: SandboxConfig): Promise<void> => {
        const existing = await ctx.get("config");
        if (existing) {
          throw new restate.TerminalError(
            `Sandbox ${ctx.key} is already configured.`,
            { errorCode: 409 }
          );
        }
        ctx.set("config", config);
      }
    ),

    destroy: restate.handlers.object.exclusive(async (ctx: SandboxCtx) => {
      const config = await ctx.get("config");
      if (config?.provider === "e2b") {
        await ctx.run("destroy-e2b", async () => {
          const { Sandbox } = await import("e2b");
          await Sandbox.kill(`rekn-${ctx.key}`);
        });
      }
      ctx.clearAll();
    }),

    getConfig: restate.handlers.object.shared(
      async (ctx: SandboxSharedCtx): Promise<SandboxConfig | null> => {
        return (await ctx.get("config")) ?? null;
      }
    ),

    readFile: restate.handlers.object.exclusive(
      async (
        ctx: SandboxCtx,
        input: { path: string }
      ): Promise<{ content: string }> => {
        const config = await requireConfig(ctx);
        const content = await ctx.run("read-file", () =>
          withConfiguredWorkspace(ctx.key, config, (workspace, cfg) =>
            withConfiguredFilesystem(workspace, cfg, (fs) =>
              runFs(() => fs.readFile(input.path, { encoding: "utf-8" }))
            )
          )
        );
        return { content: content as string };
      }
    ),

    writeFile: restate.handlers.object.exclusive(
      async (
        ctx: SandboxCtx,
        input: {
          path: string;
          content: string;
          recursive?: boolean;
          overwrite?: boolean;
        }
      ): Promise<{ ok: true }> => {
        const config = await requireConfig(ctx);
        await ctx.run("write-file", () =>
          withConfiguredWorkspace(ctx.key, config, (workspace, cfg) =>
            withConfiguredFilesystem(workspace, cfg, (fs) =>
              runFs(() =>
                fs.writeFile(input.path, input.content, {
                  recursive: input.recursive,
                  overwrite: input.overwrite,
                })
              )
            )
          )
        );
        return { ok: true };
      }
    ),

    readdir: restate.handlers.object.exclusive(
      async (
        ctx: SandboxCtx,
        input: { path: string; recursive?: boolean; maxDepth?: number }
      ): Promise<{ entries: FileEntry[] }> => {
        const config = await requireConfig(ctx);
        const entries = await ctx.run("readdir", () =>
          withConfiguredWorkspace(ctx.key, config, (workspace, cfg) =>
            withConfiguredFilesystem(workspace, cfg, (fs) =>
              runFs(() =>
                fs.readdir(input.path, {
                  recursive: input.recursive,
                  maxDepth: input.maxDepth,
                })
              )
            )
          )
        );
        return { entries: entries as FileEntry[] };
      }
    ),

    mkdir: restate.handlers.object.exclusive(
      async (
        ctx: SandboxCtx,
        input: { path: string; recursive?: boolean }
      ): Promise<{ ok: true }> => {
        const config = await requireConfig(ctx);
        await ctx.run("mkdir", () =>
          withConfiguredWorkspace(ctx.key, config, (workspace, cfg) =>
            withConfiguredFilesystem(workspace, cfg, (fs) =>
              runFs(() => fs.mkdir(input.path, { recursive: input.recursive }))
            )
          )
        );
        return { ok: true };
      }
    ),

    deleteFile: restate.handlers.object.exclusive(
      async (
        ctx: SandboxCtx,
        input: { path: string; force?: boolean }
      ): Promise<{ ok: true }> => {
        const config = await requireConfig(ctx);
        await ctx.run("delete-file", () =>
          withConfiguredWorkspace(ctx.key, config, (workspace, cfg) =>
            withConfiguredFilesystem(workspace, cfg, (fs) =>
              runFs(() => fs.deleteFile(input.path, { force: input.force }))
            )
          )
        );
        return { ok: true };
      }
    ),

    exec: restate.handlers.object.exclusive(
      async (
        ctx: SandboxCtx,
        input: {
          command: string;
          cwd?: string;
          env?: Record<string, string>;
          timeoutMs?: number;
        }
      ): Promise<CommandResult> => {
        const config = await requireConfig(ctx);
        return (await ctx.run("exec", () =>
          withConfiguredWorkspace(ctx.key, config, (workspace, cfg) => {
            const impl = workspace.sandbox;
            if (!impl?.executeCommand) {
              throw new restate.TerminalError(
                `Sandbox provider ${cfg.provider} does not support exec.`,
                { errorCode: 501 }
              );
            }
            return impl.executeCommand("/bin/sh", ["-c", input.command], {
              cwd: input.cwd,
              env: input.env,
              timeout: input.timeoutMs,
            });
          })
        )) as CommandResult;
      }
    ),
  },
});

export type SandboxService = typeof sandbox;
