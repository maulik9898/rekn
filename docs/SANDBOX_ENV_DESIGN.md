# Workspace — Abstraction (v3, scaffold implemented)

> **Status:** v3 — SCAFFOLDED. Pure workspace layer implemented at `apps/server/src/workspace/`. NOT YET wired into AgentSession. Server typecheck passes.
> **Date:** 2026-04-20
> **Prior versions:** v1, v2 in git history. v3 applied findings from 5-agent validation (see `docs/SANDBOX_IMPLEMENTATION_LOG.md` session 1).
> **Context:** `docs/SANDBOX_AND_BACKGROUND_JOBS.md` has the full upstream investigation. `docs/SANDBOX_IMPLEMENTATION_LOG.md` is the session-by-session build log.

## v3 changes from v2

- **Owned types preserved.** Rejected "re-export Mastra types" direction per 3-of-5 subagent review.
- **Collapsed `Workspace` + `JournaledWorkspace` into ONE public type.** Tool authors hold `Workspace`; `InnerWorkspace` is file-private in `impl/_inner.ts`.
- **Step counter for journal names.** `JournaledWorkspace(ctx, inner, {nextStep})` accepts a per-turn counter matching `buildAgentTools.wrapTool` — identical commands in one turn don't collide.
- **`close()` vs `destroySandbox()` split.** `close()` releases live JS handle (called per turn). `destroySandbox()` actually kills the provider-side sandbox (called only on session-end cleanup).
- **Jobs keyed by `jobId`, not `pid`.** `jobId` generated at spawn; PID stored as metadata on the record. `JobStore` interface lets the journaled wrapper swap in a VO-backed persistence layer.
- **`JobInfo.durable: boolean`.** Honest labeling — local jobs `false`, E2B jobs `true`.
- **Sandbox epoch in job records.** Jobs with `sandboxEpoch !== workspace.epoch` report status `"unknown"` and refuse to tail.
- **`timeoutMs: 0` at E2B spawn** (bug #1074). **`sandbox.setTimeout(TTL)` re-assert on every reconnect** (bug #875) — placeholder in `impl/e2b.ts` `close()` comment; actual re-assert happens at reconnect time in day-2 wiring.
- **Workspace tools register as system tools** (bypass `wrapTool`). This is the Codex-flagged double-journaling fix — NOT YET wired; documented as the day-2 pattern.
- **Mastra is IMPLEMENTATION, not API.** We use `LocalSandbox`, `LocalFilesystem`, `E2BSandbox` (lifecycle only) as providers — NOT Mastra's `Workspace` aggregator class (that class couples to Mastra Agent which we don't use).

---

## 1. Goals

1. **One façade** that agent-tool authors consume. No "call this for short commands, call that for long-running" branching in tool code.
2. **Provider-agnostic call sites.** Switching `local` → `e2b` → `daytona` is a config change, not a code change.
3. **Pure abstraction.** No Restate `ObjectContext` in the core `Workspace` interface. Durability concerns live in a thin wrapper at the VO boundary.
4. **Mastra is load-bearing but invisible.** If we ever swap it out (self-roll, replace), not one tool changes.
5. **Testable in isolation.** `Workspace` is an interface; tests use an `InMemoryWorkspace` with no Restate at all.

---

## 2. Why this shape (synthesis of investigation)

From `docs/SANDBOX_AND_BACKGROUND_JOBS.md` §7.5:

- **Mastra does filesystem + isolation + one-shot exec well.** Unified FS across local/E2B/Daytona/S3 for free. Seatbelt/bwrap wrapping for local. ~70% of what we need.
- **Mastra's process manager is broken for durable background jobs.**
  - `LocalProcessManager._tracked` is in-memory only (fine, local = ephemeral by design).
  - `DaytonaProcessManager.list()` ignores Daytona's server-side `listSessions()`. [PR #13592](https://github.com/mastra-ai/mastra/pull/13592) would fix it; author closed it as "no clear use case." We are that use case, but no upstream fix is coming.
  - `E2BProcessManager` reattach via `commands.connect(pid)` works, but has zero output backfill and three known open bugs (#875, #1031, #1055).
- Durable background jobs require: `tee`-to-file at spawn (E2B), `bytesFlushed` offset tracking (both), sandbox-epoch invalidation across `stop()`/`start()` (Daytona), `setTimeout` re-assertion on every reconnect (E2B #875), `refreshActivity()` timer (Daytona), VO K/V as source of truth for `{sandboxId, pid}`.

Conclusion: **use Mastra for filesystem/isolation/exec; own the durable-jobs layer**. Hide the split behind one interface so tool authors never see it.

**Skills are NOT part of this abstraction.** Skills are a prompt/agent concern (what capabilities the model should know about), not a sandbox concern. They live on the session/agent layer, not on `Workspace`.

---

## 3. Public interface

```ts
// apps/server/src/workspace/types.ts

export type WorkspaceProvider = "local" | "e2b" | "daytona";

export type WorkspaceConfig =
  | { provider: "local"; workspaceRoot: string; isolation?: "none" | "seatbelt" | "bwrap"; readOnly?: boolean; allowNetwork?: boolean }
  | { provider: "e2b"; template?: string; workspaceRoot?: string; envs?: Record<string, string> }
  | { provider: "daytona"; snapshot?: string; workspaceRoot?: string; envVars?: Record<string, string> };

/**
 * Session-scoped handle to a sandbox provider. Holds filesystem, exec, and durable-jobs surfaces.
 * No Restate coupling — this layer is pure. For VO-journaled usage, wrap in a `JournaledWorkspace`.
 */
export interface Workspace extends AsyncDisposable {
  readonly provider: WorkspaceProvider;
  readonly filesystem: Filesystem;
  readonly jobs: JobManager;

  /** Escape hatch for provider-specific features (port forwarding, snapshots, etc.). Type-guarded. */
  readonly unsafe: WorkspaceUnsafe;

  /**
   * Execute a one-shot command. Blocks until completion.
   * Pure (non-journaled) — if you need durability, wrap with `JournaledWorkspace`.
   * Use for: git, build, test, lint, scripts that complete within a turn.
   */
  exec(cmd: string, options?: ExecOptions): Promise<ExecResult>;

  /** Release all resources. Idempotent. Also available via `await using`. */
  close(): Promise<void>;
  [Symbol.asyncDispose](): Promise<void>;
}

export interface Filesystem {
  /** Read a UTF-8 text file. Throws ENOENT if missing. */
  readFile(path: string): Promise<string>;
  /** Read raw bytes. */
  readFileBytes(path: string): Promise<Uint8Array>;
  writeFile(path: string, contents: string | Uint8Array): Promise<void>;
  /** Atomic append (POSIX guarantee on local; server-side atomic on cloud providers). */
  appendFile(path: string, contents: string | Uint8Array): Promise<void>;
  list(path: string): Promise<DirEntry[]>;
  /** Throws FileNotFoundError if missing. */
  stat(path: string): Promise<FileStat>;
  /** Returns null if missing — use instead of a separate `exists()` check. */
  tryStat(path: string): Promise<FileStat | null>;
  remove(path: string, options?: { recursive?: boolean }): Promise<void>;
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
}

export interface JobManager {
  /**
   * Start a long-running background job. Non-blocking — returns a handle immediately.
   *
   * Durability contract:
   * - E2B: processes survive pause/resume (VM snapshot). Spawn tees stdout to file for backfill.
   *   Reattach via `get()` after VO replay.
   * - Daytona: sessions + server-side log buffer survive until `stop()`. Reattach via `get()`
   *   reads full log history (HTTP) then switches to WS follow.
   * - Local: throws `JobsUnsupportedError`. Local is ephemeral by design — use `exec()` for
   *   short commands; we do not pretend to offer durability the OS can't give us.
   */
  start(cmd: string, options?: JobOptions): Promise<BackgroundJob>;

  /** Reattach to an existing job by id. Throws `JobNotFoundError` if gone. */
  get(jobId: string): Promise<BackgroundJob>;

  /** Enumerate jobs tracked for this workspace. */
  list(): Promise<JobInfo[]>;
}

/**
 * Handle to a running (or recently-exited) background job.
 * Holds persistent state: id, pid, command, starting byte offset.
 * All output methods read from the job's durable log buffer (E2B file / Daytona server log).
 */
export interface BackgroundJob {
  readonly jobId: string;
  readonly pid: string;
  readonly command: string;
  readonly startedAt: number;

  /**
   * Stream output as an async iterable. Supports cancellation via `AbortSignal` or `break`.
   *
   * Each chunk carries its byte offset so consumers can persist `bytesFlushed` for dedupe
   * across VO replays. Pass `fromByte` to resume from a persisted offset.
   */
  output(options?: {
    fromByte?: number;
    signal?: AbortSignal;
  }): AsyncIterable<JobOutputChunk>;

  /** Block until the job exits. Returns the final result. */
  wait(options?: { signal?: AbortSignal }): Promise<ExecResult>;

  /** Send a signal. Default SIGTERM. Returns true if the job was killed, false if already exited. */
  kill(signal?: "SIGTERM" | "SIGKILL"): Promise<boolean>;

  sendStdin(data: string): Promise<void>;
}

export interface JobOutputChunk {
  stream: "stdout" | "stderr";
  data: string;
  byteOffset: number;
}

export interface ExecOptions {
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  stdin?: string;
  signal?: AbortSignal;
}

export interface JobOptions {
  cwd?: string;
  env?: Record<string, string>;
  /** Client-supplied idempotency key. Reusing the same key skips re-spawn if the job still runs. */
  idempotencyKey?: string;
}

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
}

export interface JobInfo {
  jobId: string;
  pid: string;
  command: string;
  status: "running" | "exited" | "unknown";
  exitCode?: number;
  startedAt: number;
}

export interface DirEntry {
  name: string;
  path: string;
  kind: "file" | "directory" | "symlink";
}

export interface FileStat {
  path: string;
  kind: "file" | "directory" | "symlink";
  size: number;
  mtimeMs: number;
}

/** Typed escape hatch. Type-guarded by provider. */
export type WorkspaceUnsafe =
  | { provider: "local"; root: string }
  | { provider: "e2b"; sandbox: import("e2b").Sandbox }
  | { provider: "daytona"; sandbox: import("@daytonaio/sdk").Sandbox };

// --- Errors ---

export class WorkspaceError extends Error {
  constructor(message: string) { super(message); this.name = "WorkspaceError"; }
}

export class FileNotFoundError extends WorkspaceError {
  constructor(public readonly path: string) {
    super(`File not found: ${path}`);
    this.name = "FileNotFoundError";
  }
}

export class JobNotFoundError extends WorkspaceError {
  constructor(public readonly jobId: string) {
    super(`Background job not found: ${jobId}`);
    this.name = "JobNotFoundError";
  }
}

export class JobsUnsupportedError extends WorkspaceError {
  constructor(public readonly provider: WorkspaceProvider) {
    super(`Durable jobs are not supported for provider "${provider}". Use exec() for one-shot commands.`);
    this.name = "JobsUnsupportedError";
  }
}
```

## 4. Restate integration — `JournaledWorkspace` wrapper

Durability and journaling live **outside** the `Workspace` interface. A thin wrapper at the VO boundary adds `ctx.run(...)` around mutating operations:

```ts
// apps/server/src/workspace/journaled.ts

import type { ObjectContext } from "@restatedev/restate-sdk";
import type { Workspace, ExecResult, ExecOptions, JobOptions, BackgroundJob } from "./types";

/**
 * Restate-aware wrapper. Journals durable operations; delegates pure reads directly.
 *
 * Use inside VO handlers:
 *   const workspace = await buildWorkspace(cfg);
 *   const journaled = new JournaledWorkspace(ctx, workspace);
 *   await journaled.exec("git pull");   // journaled via ctx.run
 *   await journaled.filesystem.readFile("x"); // pure, direct
 */
export class JournaledWorkspace {
  constructor(
    private readonly ctx: ObjectContext,
    private readonly inner: Workspace,
  ) {}

  get provider() { return this.inner.provider; }
  get filesystem() { return this.inner.filesystem; }  // reads are pure; no journaling needed
  get unsafe() { return this.inner.unsafe; }

  async exec(cmd: string, options?: ExecOptions): Promise<ExecResult> {
    return this.ctx.run(`workspace.exec:${stableHash({ cmd, options })}`, () =>
      this.inner.exec(cmd, options),
    );
  }

  readonly jobs = {
    start: async (cmd: string, options?: JobOptions): Promise<BackgroundJob> => {
      const snapshot = await this.ctx.run(`workspace.jobs.start:${options?.idempotencyKey ?? stableHash({ cmd, options })}`, async () => {
        const job = await this.inner.jobs.start(cmd, options);
        return { jobId: job.jobId, pid: job.pid, command: job.command, startedAt: job.startedAt };
      });
      return this.inner.jobs.get(snapshot.jobId);
    },

    get: (jobId: string) => this.inner.jobs.get(jobId),
    list: () => this.inner.jobs.list(),
  };
}
```

Key property: **the `Workspace` interface itself knows nothing about Restate**. Tests use `InMemoryWorkspace` directly with no `ObjectContext` mock. VO handlers construct `JournaledWorkspace(ctx, workspace)`.

## 5. Factory

```ts
// apps/server/src/workspace/build.ts

import type { WorkspaceConfig, Workspace } from "./types";

export async function buildWorkspace(cfg: WorkspaceConfig): Promise<Workspace> {
  switch (cfg.provider) {
    case "local":   return (await import("./impl/local")).create(cfg);
    case "e2b":     return (await import("./impl/e2b")).create(cfg);
    case "daytona": return (await import("./impl/daytona")).create(cfg);
  }
}
```

## 6. Tool author experience

```ts
// apps/server/src/agent/tools/read-file.ts
import { workspace } from "../session";  // JournaledWorkspace bound to this session's VO

export const readFile = tool({
  name: "read_file",
  description: "Read a file from the workspace.",
  inputSchema: z.object({ path: z.string() }),
  execute: async ({ path }) => workspace.filesystem.readFile(path),
});

// apps/server/src/agent/tools/run-shell.ts
export const runShell = tool({
  name: "run_shell",
  description: "Run a short shell command.",
  inputSchema: z.object({ cmd: z.string(), cwd: z.string().optional() }),
  execute: async ({ cmd, cwd }) => workspace.exec(cmd, { cwd }),
});

// apps/server/src/agent/tools/start-dev-server.ts
export const startDevServer = tool({
  name: "start_dev_server",
  description: "Start a long-running dev server in the background.",
  inputSchema: z.object({ cmd: z.string() }),
  execute: async ({ cmd }) => {
    const job = await workspace.jobs.start(cmd, { idempotencyKey: `dev-server:${cmd}` });
    return { jobId: job.jobId, pid: job.pid };
  },
});

// apps/server/src/agent/tools/tail-job.ts
export const tailJob = tool({
  name: "tail_job",
  description: "Stream output from a running background job.",
  inputSchema: z.object({ jobId: z.string(), maxLines: z.number().default(100) }),
  execute: async ({ jobId, maxLines }) => {
    const job = await workspace.jobs.get(jobId);
    const lines: string[] = [];
    for await (const chunk of job.output()) {
      lines.push(chunk.data);
      if (lines.length >= maxLines) break;
    }
    return { output: lines.join("") };
  },
});
```

**No import of Mastra, no `workspace.sandbox.e2b`, no `ctx.run(...)` anywhere in tool code.** Tool authors see one shape; implementation delegates internally.

## 7. Internal implementation (hidden)

```ts
// apps/server/src/workspace/impl/e2b.ts  (internal — not exported from index.ts)

import type { Workspace, WorkspaceConfig } from "../types";
import { buildMastraWorkspace } from "./_mastra";
import { MastraFilesystemAdapter } from "./_filesystem-adapter";
import { E2BJobs } from "../jobs/e2b";

type E2BConfig = Extract<WorkspaceConfig, { provider: "e2b" }>;

export async function create(cfg: E2BConfig): Promise<Workspace> {
  const mastra = await buildMastraWorkspace(cfg);
  const rawSandbox = mastra.sandbox.e2b;  // escape hatch into raw e2b SDK

  const filesystem = new MastraFilesystemAdapter(mastra.filesystem);
  const jobs = new E2BJobs(rawSandbox);

  return {
    provider: "e2b",
    filesystem,
    jobs,
    unsafe: { provider: "e2b", sandbox: rawSandbox },

    async exec(cmd, options) {
      const r = await mastra.sandbox.executeCommand(cmd, options);
      return { stdout: r.stdout, stderr: r.stderr, exitCode: r.exitCode, timedOut: r.timedOut ?? false };
    },

    async close() {
      await mastra.sandbox.destroy();
    },

    [Symbol.asyncDispose]() {
      return this.close();
    },
  };
}
```

## 8. File layout

```
apps/server/src/workspace/
  types.ts                     # Public: Workspace, Filesystem, JobManager, BackgroundJob, errors
  build.ts                     # Public: buildWorkspace(cfg)
  config.ts                    # Public: WorkspaceConfig zod schema (shared with contracts)
  journaled.ts                 # Public: JournaledWorkspace(ctx, inner) — VO-boundary wrapper
  index.ts                     # Public exports only
  in-memory.ts                 # Public: InMemoryWorkspace for tests
  impl/
    _mastra.ts                 # internal: buildMastraWorkspace(cfg)
    _filesystem-adapter.ts     # internal: wraps Mastra FS → our Filesystem
    local.ts                   # LocalWorkspace (jobs throws JobsUnsupportedError)
    e2b.ts                     # E2BWorkspace
    daytona.ts                 # DaytonaWorkspace
  jobs/
    e2b.ts                     # E2BJobs — raw e2b SDK + tee-to-file + #875/#1031 handling
    daytona.ts                 # DaytonaJobs — raw @daytonaio/sdk + listSessions + epoch + bytesFlushed
```

## 9. Design invariants

1. **Nothing Mastra-shaped escapes `impl/` or `jobs/`.** Public surface exports only `types.ts`, `build.ts`, `journaled.ts`, `in-memory.ts`, `config.ts`.
2. **`Workspace` is pure.** No `ObjectContext`, no `ctx.run`, no Restate imports. Durability is added by `JournaledWorkspace` at the VO boundary.
3. **No silent fallback.** `LocalWorkspace.jobs.start()` throws `JobsUnsupportedError` loudly rather than degrading to ephemeral spawn.
4. **Provider-specific quirks live in provider-specific files.** E2B's `timeoutMs: 0`, `setTimeout` re-assert, `#1031` workaround live in `jobs/e2b.ts`. Daytona's `sandboxEpoch`, `bytesFlushed`, `refreshActivity()` live in `jobs/daytona.ts`.
5. **Async iteration for streaming.** `BackgroundJob.output()` returns `AsyncIterable<JobOutputChunk>`. Matches Node 20+ idioms, integrates naturally with durable-streams producers.
6. **Resource management.** `Workspace` is `AsyncDisposable` — supports `await using` in Node 22 / TS 5.2.
7. **Skills are NOT here.** Skills loader lives at the session/agent layer. `Workspace` is filesystem + exec + jobs, nothing more.
8. **Testability.** `InMemoryWorkspace` is a first-class public export. Unit tests construct it directly; no Restate, no cloud providers, no mocks of fat interfaces.

## 10. Resolved design questions

| # | Question | Resolution |
|---|---|---|
| 1 | Is `exec` vs `jobs.start` a clear split? | Yes — keep both. Semantic difference (blocking+complete vs non-blocking+durable) is real. |
| 2 | Job durability scope — session or cross-session? | Session-scoped on day 1. Promote to cross-session `SandboxJobs` VO only when product demands it. |
| 3 | Local `jobs.start` — throw or degrade? | Throw `JobsUnsupportedError`. Explicit, typed, documented. Consistent semantics matter more than feature parity. |
| 4 | Config evolution — union or plugin registry? | Union is fine for 3-5 providers. Revisit if we ever exceed that. |
| 5 | Filesystem paths — workspace-relative or absolute? | Workspace-relative, resolved against `workspaceRoot`. Provider-agnostic. |
| 6 | Skills on `Workspace`? | **No — hoisted out.** Skills are an agent/prompt concern. |
| 7 | `ctx` in sandbox methods? | **No — dropped from interface.** Use `JournaledWorkspace(ctx, inner)` wrapper at VO boundary. |

## 11. Review log

| Date | Reviewer | Outcome |
|------|----------|---------|
| 2026-04-20 | Clean-code / staff-engineer review (subagent) | Approve-with-changes. Specific items in §12 applied to v2. |
| 2026-04-20 | Codex (codex:rescue) | Independent second opinion — captured separately |

## 12. Changes from v1 (applied from review)

- Renamed `SandboxEnv` → `Workspace`. `SandboxEnv` collided with `process.env` intuition and with the provider-level "sandbox" resource. Mastra/Cursor/Codex all use "workspace".
- Dropped `ctx: ObjectContext` from the core interface. Added `JournaledWorkspace(ctx, inner)` wrapper at VO boundary. Prevents tests from mocking Restate's 15-method `ObjectContext`; keeps `Workspace` as a pure abstraction.
- Removed `Filesystem.exists()`. Replaced with `tryStat()` returning `FileStat | null`. Discourages the check-then-act race-condition antipattern.
- Hoisted `SkillRegistry` out of `Workspace`. Skills are an agent/prompt concern, not a sandbox concern.
- Renamed `JobHandle` → `BackgroundJob`. It holds state, not a pointer.
- Replaced `JobHandle.tail({ onStdout, onStderr, fromByte })` with `BackgroundJob.output()` returning `AsyncIterable<JobOutputChunk>`. Aligns with Node 20+ idioms and Rekn's durable-streams patterns.
- Renamed `CommandResult` → `ExecResult` (symmetry with `exec()`).
- Renamed `ExecOpts`/`JobOpts` → `ExecOptions`/`JobOptions` (project convention).
- Replaced `destroy()` with `close()` + `[Symbol.asyncDispose]()` for `await using` support.
- Split `Filesystem.readFile(path, encoding?)` into `readFile(): Promise<string>` (utf8 default) + `readFileBytes(): Promise<Uint8Array>`. Eliminates return-type-depends-on-argument.
- Renamed `JobOptions.jobId` → `idempotencyKey`. Client-input and server-output should not share a name.
- Renamed `SandboxJobsUnsupportedError` → `JobsUnsupportedError`. Removed the `Sandbox` prefix once surface is `Workspace`.
- Changed `JobManager.get()` to throw `JobNotFoundError` instead of returning `null`. Matches error-throwing idiom across the rest of the codebase.
- Added `Workspace.unsafe` escape hatch (discriminated union by provider) for provider-specific features like port forwarding, snapshots, raw SDK access. Explicitly unsafe, type-guarded.
- Added `AbortSignal` support to `exec`, `jobs.start`, `BackgroundJob.output`, `BackgroundJob.wait`. Cancellation consistency with the rest of the stack.
- Added first-class `InMemoryWorkspace` export for tests.
- Modeled errors as a typed hierarchy (`WorkspaceError` → `FileNotFoundError`, `JobNotFoundError`, `JobsUnsupportedError`).

---

**Ready for implementation-approval review. After sign-off, next step is a minimal scaffold (types.ts + build.ts + one provider, likely E2B) as a spike.**
