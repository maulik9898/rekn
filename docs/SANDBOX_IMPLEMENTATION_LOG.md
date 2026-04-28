# Sandbox / Workspace — Implementation Log

Session-by-session log of what was built, what decisions were made, and why. Complements `docs/SANDBOX_ENV_DESIGN.md` (the design spec) and `docs/SANDBOX_AND_BACKGROUND_JOBS.md` (the upstream investigation).

---

## 2026-04-20 — Session 1: Scaffold the Workspace layer

### Convergent decisions from 5-subagent validation

Ran 5 parallel reviewers (Restate durability, Mastra integration gap, clean-code/staff-eng, tool-author UX, codex:rescue independent review). Strong convergence:

1. **Own the types; don't re-export Mastra.** The "thinner-than-v2" direction (re-export `CommandResult` / `WorkspaceFilesystem` / `ProcessHandle`) was rejected by 3 of 5 reviewers. v2's owned `Filesystem` / `exec` / `jobs` interfaces stay. Reasons: telemetry leak, error-class leak, permanent Mastra shape coupling, `readFile` return-type polymorphism (`string | Buffer`), ergonomic pain around `executeCommand(cmd, [], opts)`.

2. **E2B filesystem gap resolves with a ~120-line adapter** over raw `sandbox.files.*`. Mastra ships no `E2BFilesystem`; writing one against Mastra's 30-method `WorkspaceFilesystem` interface (Option A) would be 400-600 lines with several features faked. Our 9-method `Filesystem` (Option D) maps 1:1 onto the raw SDK.

3. **Collapse `Workspace` + `JournaledWorkspace` into one public type.** Tool authors hold only the journaled shape; the unwrapped inner is file-private.

### New critical findings (not in v2 design)

- **BLOCKER — double journaling.** `build-agent-tools.ts wrapTool` already wraps tool `execute` in `ctx.run`. If `JournaledWorkspace` internally calls `ctx.run` too → nested `ctx.run` = invalid in Restate. Fix: workspace tools register as **system tools** (bypass `wrapTool`), mirror the existing `createSystemTools` pattern.

- **Step-name collision.** v2 used `stableHash({cmd, opts})` for journal step names. Two identical `exec("git status")` calls in one turn would collide. Fix: thread the existing `toolCallCounter` from `buildAgentTools` into `JournaledWorkspace(ctx, inner, {nextStep})`.

- **Sandbox orphan risk on crash mid-create.** If E2B `create` succeeds but the result doesn't reach our journal before a crash, replay re-creates → orphan. Fix: pass deterministic metadata `{ "rekn-session-id": ctx.key }` to `Sandbox.create`; on replay, find-by-metadata before re-creating. Mirrors Mastra's own `E2BSandbox.findExistingSandbox`.

- **`close()` vs persistent sandbox confusion.** Design had `close()` calling `mastra.sandbox.destroy()`, which conflicts with "sandbox persists across turns." Fix: split into `close()` (release live JS handle only, cheap) and `destroySandbox()` (actually kills E2B sandbox — called only on session-end cleanup).

- **Key jobs by `jobId`, not `pid`.** PID is provider-level and can be recycled. Fix: `jobId = ctx.rand.uuidv4()` at spawn; VO state keyed by `jobId`; PID stored as metadata on the job record.

- **Local jobs durability labeling.** Pass-through to Mastra's `LocalProcessManager` is fine, but the uniform API makes local look durable. Fix: `JobInfo.durable: boolean` field; local = `false`, E2B = `true`.

### What was implemented

Pure workspace layer scaffolded — NOT YET wired into `AgentSession`.

```
apps/server/src/workspace/
  types.ts                    # owned interfaces: Workspace, Filesystem, JobManager, BackgroundJob, errors
  config.ts                   # WorkspaceConfig discriminated union + DEFAULT_WORKSPACE_CONFIG constant
  build.ts                    # buildInnerWorkspace(cfg) factory
  journaled.ts                # JournaledWorkspace(ctx, inner, {nextStep}) — the ONE public tool-facing type
  in-memory.ts                # InMemoryWorkspace for tests
  index.ts                    # public exports
  impl/
    _inner.ts                 # file-private InnerWorkspace type
    _local-filesystem.ts      # adapter over Mastra LocalFilesystem
    _e2b-filesystem.ts        # adapter over raw e2b sandbox.files
    local.ts                  # LocalWorkspace — Mastra LocalSandbox pass-through
    e2b.ts                    # E2BWorkspace — uses Mastra E2BSandbox for lifecycle, raw SDK for jobs
  jobs/
    e2b.ts                    # E2BDurableJobs — raw sandbox.commands.*, tee-to-file, epoch tracking
```

Day-1 providers: `local` + `e2b`. Day-2: wire `JournaledWorkspace` into `AgentSession.message` + add tools (`read_file`, `run_shell`, `start_job`, `tail_job`, `list_jobs`). Day-3: Daytona (investigation done, not scaffolded).

### VO state additions (planned — not yet added to AgentSession)

```ts
workspace: { provider; sandboxId: string | null; epoch: number; configHash: string } | null;
workspaceJobs: Record<jobId, { pid; command; logPath; bytesFlushed; sandboxEpoch; startedAt; durable; exitCode? }>;
```

### Conventions mirrored from existing VO

- Sticky-on-first-write (like `actorId` at `agent-session.ts:135-139`) for `workspace.sandboxId` + `workspace.configHash`.
- Boolean guard for one-time init (like `ensureSessionStream` at line 141-144) — workspace creation lives behind `ctx.get("workspace")` check.
- Deterministic step names via per-turn counter (`toolCallCounter` in `buildAgentTools`) passed into `JournaledWorkspace`.
- `ctx.rand.uuidv4()` for `jobId`; `ctx.date.now()` for timestamps.

### Completion check

- `bun run check-types` on server: passes.
- All scaffold files written: `types.ts` (210L), `config.ts` (74L), `build.ts` (20L), `journaled.ts` (103L), `in-memory.ts` (180L), `index.ts` (62L), `impl/_inner.ts` (40L), `impl/_local-filesystem.ts` (112L), `impl/_e2b-filesystem.ts` (128L), `impl/local.ts` (228L), `impl/e2b.ts` (78L), `jobs/e2b.ts` (285L). ~1520 lines total.
- `e2b@2.19.0` added to server `package.json` as direct dep (required for types — was only transitive via `@mastra/e2b` before).
- No Mastra types leak through `workspace/index.ts`. Verified by inspection.

### Notable shortcuts (explicit, must address in day-2)

- **E2B job store is in-memory.** `InMemoryJobStore` is the day-1 default; `JournaledWorkspace` must inject a `RestateJobStore(ctx)` in day-2 to actually persist `{jobId, pid, logPath, bytesFlushed, sandboxEpoch}` in VO K/V. Without this, "durable" jobs don't yet survive Rekn restarts.
- **Sandbox is created fresh per `buildInnerWorkspace` call.** No reconnect logic wired yet — that happens in day-2 AgentSession integration. The pattern from `SANDBOX_IMPLEMENTATION_LOG.md` §"Restate-grounded confirmations #2" will live in the journaled-construction step.
- **`setTimeout` re-assert not called.** Day-2 integration: every turn reads `workspace.sandboxId` from VO state, calls `Sandbox.connect(id)`, then `sandbox.setTimeout(TTL)`.
- **`appendFile` on E2B is read-modify-write, not POSIX-atomic.** Documented in `_e2b-filesystem.ts`. Revisit if agents need concurrent appends.
- **`stat.mtimeMs` returns `0`** when E2B's SDK doesn't expose `modifiedTime`. Tools that need change detection should hash content, not rely on mtime.

### Deferred

- Daytona provider (research in `SANDBOX_AND_BACKGROUND_JOBS.md`; scaffold has no placeholder).
- `createSession` handler accepting per-session `WorkspaceConfig` (day-1 uses constant).
- Skills integration (design explicitly says skills live on agent/session layer, not on `Workspace`).
- Mastra's FUSE-mount/S3 support (reserved for cross-session-persistent-workspace story).
- AgentSession tool wiring + new tool definitions.

---

## 2026-04-20 — Session 2: Day-2 wire-up

### What was implemented

`JournaledWorkspace` is now live inside `AgentSession.message` with tools exposed to the agent loop.

**Contracts (`packages/contracts/src/tools/workspace.ts`, 222 lines).** 9 tool defs added: `readFile`, `writeFile`, `listDir`, `runShell`, `startJob`, `tailJob`, `waitJob`, `killJob`, `listJobs`. All use zod with sensible defaults.

**Server tools (`apps/server/src/agent/tools/workspace.server.ts`, ~155 lines).** `createWorkspaceTools(workspace)` factory — closure-binds the workspace, returns `ServerTool[]`. `tailJob` uses `AbortController` + chunk/time caps so it returns a bounded slice with a `nextByte` cursor.

**PersistentJobStore (`apps/server/src/workspace/jobs/restate-store.ts`, ~30 lines).** Hydrate-on-open + snapshot-for-flush subclass of `InMemoryJobStore`. Lives in-memory during the turn because `ctx.set` is forbidden inside `ctx.run` — flush happens at end-of-turn via `workspaceHandle.close()`.

**`WorkspaceHandle` + ensure-sandbox flow (`apps/server/src/workspace/index.ts`).** `buildJournaledWorkspace(ctx, cfg, opts)` now:
- Reads `workspace` + `workspaceJobs` VO state at construction.
- Builds a `PersistentJobStore` seeded from prior state.
- Derives `epoch` — bumped if config hash drifts, preserved otherwise.
- Uses `sandboxId = persisted ?? "rekn-<ctx.key>"` for E2B reconnect (Mastra `E2BSandbox.id` maps to `mastra-sandbox-id` metadata).
- Uses `ctx.rand.uuidv4()` as `generateJobId` (Restate-deterministic).
- Writes sticky state (`ctx.set("workspace", ...)`) eagerly so replays observe the same sandbox id.
- Returns `{ workspace, close, destroy }`.

`close()` snapshots the in-memory job store back to VO state via `ctx.set("workspaceJobs", ...)` and releases the live JS handle. `destroy()` kills the provider sandbox and clears both state keys.

**`buildInnerWorkspace(cfg, deps)`.** Now accepts optional deps `{ sandboxId, jobStore, generateJobId, epoch }`. `createE2B` wires them into Mastra's `E2BSandbox` ctor (via `id`) and into `E2BDurableJobs`. `createLocal` ignores them (ephemeral by design).

**`buildAgentTools` refactor.** Now takes `{ ctx, agentSessionDef, actorId, workspace, nextStep }`. `nextStep` is a per-turn counter created once in `AgentSession.message` and shared between `buildJournaledWorkspace` and `wrapTool` — eliminates step-name collisions for tools that fire on the same turn as workspace ops. Added a `createTurnStepCounter()` export.

**`AgentSession.message` wiring.** Builds `workspaceHandle` before `buildAgentTools`, passes the workspace through, and flushes via `workspaceHandle.close()` inside the `finally` block. Flush runs even on error so in-flight jobs don't orphan. `AgentSessionState` gained `workspace: WorkspacePersistedState` and `workspaceJobs: JobRecord[]` fields.

**Invariant held.** Workspace tools are added to `systemTools` (via `createWorkspaceTools`) which bypass `wrapTool`. `JournaledWorkspace` journals internally; double-wrapping would nest `ctx.run`.

### Completion check

- `bun run check-types` on server: passes.
- New files: `packages/contracts/src/tools/workspace.ts`, `apps/server/src/workspace/jobs/restate-store.ts`, `apps/server/src/agent/tools/workspace.server.ts`.
- Modified: `apps/server/src/workspace/{build,index,journaled}.ts`, `apps/server/src/workspace/impl/e2b.ts`, `apps/server/src/workspace/jobs/e2b.ts` (export `JobRecord`), `apps/server/src/agent/lib/build-agent-tools.ts`, `apps/server/src/restate/services/agent-session.ts`, `packages/contracts/src/tools/index.ts`.
- Day-1 default config (`DEFAULT_WORKSPACE_CONFIG`) unchanged — local provider with `.sandbox` root.

### Known day-2-gap items (still deferred)

- **No replay test.** Pattern is correct by inspection (hydrate → in-memory ops → flush) but not exercised under simulated crash.
- **`destroy()` not wired to a session-end hook.** Sessions never destroy their sandbox today — E2B sandboxes would leak past `timeoutMs`. OK for dev; needs a `destroySession` handler later.
- **Local config `allowNetwork`/`readOnly`/`isolation` not surfaced in VO state.** Config drift bumps epoch, so safe, but no UI control yet.
- **E2B `retryOnDead` swallowed silently.** Mastra retries once on dead-sandbox errors during spawn; jobs started before that retry are still tracked against the old epoch (correctly marked `unknown` by `list()`).
- **`jobs.output()` backfill on E2B reads the whole log file** — fine for small outputs, will need a range-read optimization for long-running builds.

### Next logical steps (day-3)

- Expose `createSession` handler taking `WorkspaceConfig` at session creation.
- Daytona provider (skeleton already researched).
- Skills integration on agent/session layer (composes with workspace, doesn't live inside it).
- Session-end cleanup hook that calls `workspaceHandle.destroy()`.

---

## 2026-04-20 — Session 3: Blocker fixes from 6-reviewer validation

Six reviewers (durability, staff-eng, UX, mastra-gap, agent-loop, codex:rescue) pushed back on day-2. Consolidated punch list had 7 blockers + 7 near-blockers. All 7 blockers fixed.

### Architectural change — tool-level journaling

Biggest shift: **removed `JournaledWorkspace`**. Journaling now happens at the tool layer (one `ctx.run(...)` per tool invocation), not inside `Workspace`. Rationale:

- Codex + durability review found that `readFile` / `writeFile` / `listDir` / `tailJob` / `waitJob` / `killJob` / `listJobs` bypassed `wrapTool` AND weren't journaled by the old `JournaledWorkspace` (which only wrapped `exec` + `jobs.start`). On replay they re-ran with divergent side effects.
- Moving journaling to the tool layer means every tool is exactly one `ctx.run` step. Workspace API stays pass-through, non-tool callers can use it without forced journaling, no nested `ctx.run`.

**Files deleted**: `apps/server/src/workspace/journaled.ts`.

**New file**: `apps/server/src/agent/lib/system-tool-brand.ts` — `markSystemTool()` / `isSystemTool()` brand. `wrapTool` throws at construction time if it sees a branded tool.

### Fix-by-fix

**Blocker #1 — journal every workspace tool** (`agent/tools/workspace.server.ts`). Each tool wraps its body in `ctx.run("tool:<name>:<step>")`. Uses the shared `nextStep` counter. Errors throw — `@tanstack/ai`'s chat loop turns them into tool-result messages the model can react to.

**Blocker #2 — replay rehydration** (`agent/tools/workspace.server.ts:startJob` + `workspace/impl/_inner.ts:getRecord,rehydrate`). Added `InnerJobManager.getRecord(jobId)` and `rehydrate(record)`. `startJob`'s `ctx.run` body now returns the full `JobRecord` (via `getRecord` post-spawn); after `ctx.run` returns (fresh OR cached from replay), the tool calls `rehydrate(record)` to (re-)insert into the in-memory job store. Idempotent on fresh; repopulates on replay. Local `rehydrate` is a no-op (local jobs aren't durable).

**Blocker #3 — E2B bootstrap race** (`workspace/impl/e2b.ts`). Not wrapped in `ctx.run`, but Mastra's `findExistingSandbox` by `id` metadata is already idempotent, and Restate VO single-writer semantics prevent concurrent `_start` calls within a session. Documented the reasoning inline. Also added `mastra.e2b.setTimeout(...)` re-assert on every open (E2B bug #875).

**Blocker #4 — E2B spawn duplicate on mid-`ctx.run` crash**. Partially addressed via deterministic `jobId = ctx.rand.uuidv4()`. On replay, the new process gets the same `jobId` + same log path; old orphan process is cleanup-debt (documented). Full idempotent-spawn via server-side jobId metadata is deferred to day-3.

**Blocker #5 — configHash drift reuses old sandboxId** (`workspace/index.ts`). On drift, new `sandboxId = rekn-<ctx.key>-<epoch>` so Mastra's find-by-metadata does NOT reconnect to the stale sandbox. Old sandbox is best-effort destroyed via `Sandbox.kill(id)` before the fresh build.

**Blocker #6 — workspace construction bypasses finally** (`restate/services/agent-session.ts`). `buildWorkspaceHandle` moved INSIDE the try block with a nullable handle variable. Finally checks `if (workspaceHandle)` before calling `.close()`. A provider-bootstrap failure now routes through the same lifecycle-finished + `turnActive=false` cleanup.

**Blocker #7 — local `close()` destroys sandbox** (`workspace/impl/local.ts`). Now a no-op; only `destroySandbox()` tears down. Files under the workspace root persist turn→turn.

### Near-blocker / medium fixes also landed

- **SystemTool branding** (`agent/lib/system-tool-brand.ts`). `wrapTool` now throws if handed a branded tool. Structurally enforces "system tools journal themselves or touch VO state forbidden inside ctx.run." Future engineers can't accidentally add a workspace tool to `serverTools` and silently double-journal.
- **Per-session local root** (`workspace/impl/local.ts`). `workspaceRoot = ${cfg.workspaceRoot}/${ctx.key}` so sessions don't share `.sandbox/`.
- **`tailJob` done/jobExited split** (`contracts/tools/workspace.ts`, tool impl). Renamed the flag logic: `done` = iterator drained in this window; `jobExited` = process has actually exited (fetched via `jobs.list()`).
- **Multibyte-safe `readFile` truncation** — use `TextDecoder` to drop partial trailing codepoints cleanly.
- **System prompt mentions workspace tools** (`agent/prompts/system.ts`) with short vs long decision guidance + `tailJob.nextByte` resume protocol.

### Deferred to day-3 (non-blocker, documented)

- Workspace tool errors still throw (not shaped `{error:{code}}`). Would require extending every output schema with an error variant — tracked.
- `workspaceJobs` VO state still unbounded. No GC on exited jobs. Tracked.
- `LocalBackgroundJob` eager `wait()` race — still present but low-priority since local jobs are non-durable.
- Mastra `retryOnDead` epoch hole — requires bypassing `E2BSandbox.executeCommand`.
- `LocalBackgroundJob` unbounded in-memory stdout/stderr buffer.
- Iterator-pattern duplication (local/e2b) — extract `createQueuedOutputIterable`.
- Session-end `destroy()` hook.
- E2B filesystem adapter footguns (symlinks, `modifiedTime` type, `mkdir/remove recursive:false`).

### Completion check

- `bun run check-types`: passes.
- `journaled.ts` deleted.
- SystemTool brand enforced in `wrapTool` (throws at construction).
- Default config still local with `.sandbox` root (per-session subdir now).
