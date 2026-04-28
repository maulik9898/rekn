# Sandbox + Background Jobs — Research & Discussion Notes

> **Status:** RESEARCH IN PROGRESS — current leading candidate is a **Mastra Workspace spike**. Packages installed (2026-04-20); server typecheck clean. No code planned until the spike's exit criteria are reviewed.
> **Dates:** initial 2026-04-19, continued investigation 2026-04-20.
> **Author context:** Raw notes from two discussions + multiple parallel agent investigations (sandbox-agent, ComputeSDK, Mastra Workspace, OpenAI Agents SDK, other multi-provider candidates). Recommendations below are the assistant's opinions only — not user-approved decisions. Treat all "recommended", "winner", and "rejected" labels as starting points for further discussion, not conclusions.
>
> **Narrowed goal (2026-04-20):** a **uniform fs + process tool surface** where switching providers is a one-line type change. A **truly-local provider that binds to the host machine** (real `child_process`, real disk — NOT an in-memory virtual shell or a container) is a hard requirement. Durability is **provider-differentiated, not uniform** (see §7.5): local = ephemeral by design (subprocesses die with Rekn — that's the correct semantic, not a gap), E2B = durable with SDK-level reattach, Daytona = durable with a small shim.

---

## 1. Goal

Add a **configurable sandbox environment** to Rekn agents so an agent (or subagent) can:

1. Get an isolated workspace (host /tmp dir, Docker container, hosted E2B/Daytona sandbox, etc.)
2. Clone a repo into that workspace if needed
3. Run shell commands and edit files inside it
4. Pick the provider per request/session — with **local as a supported option** for dev
5. Track **long-running background processes** (e.g. dev server, watcher) whose lifetime exceeds a single agent turn

This must compose cleanly with the existing Restate Virtual Object (VO) model and the per-turn `MessageInput` flow.

---

## 2. Current Rekn state (what's there today)

Read-only investigation results from `apps/server/src/`:

| Layer | File | Today |
|---|---|---|
| HTTP entry | `routes/agent-session-stream.ts:13-43` | `POST /api/agent-sessions/:sessionId/message` — accepts `request.body` (any shape), forwards to Restate ingress. No schema validation. |
| oRPC entry | `routers/index.ts:38-49` | `sendAgentSessionMessage` accepts `SendAgentSessionMessageInputSchema`. |
| Request schema | `agent/lib/normalize-input.ts:20-22` | `MessageInput` = TanStack shape (`messages[]`, `data.actorId`) OR legacy (`content`, `actorId`, `sessionId`, optional `parentSessionId`, `subagentTask`). **No sandbox/env config field.** |
| VO handler | `restate/services/agent-session.ts:105-254` | `message` handler reads `messages` + `turnEpoch` from K/V, calls `buildAgentTools` once per turn, then `createAgentLoop({...})`. |
| Agent loop | `agent/lib/agent-loop.ts:25-36` | `AgentLoopConfig` = `{adapter, ctx, input, messages, modelOptions, systemPrompts, tools, turnEpoch}`. **No sandbox config slot.** |
| Tool builder | `agent/lib/build-agent-tools.ts:71-109` | Wraps each tool's `execute` in `ctx.run(\`tool:${name}:${idx}\`, ...)` for journaling. Returns a list of `ServerTool[]`. |
| System tools | `agent/lib/system-tools.ts:14-114` | `createSubagent` — fires child VOs (`ctx.objectClient(...).message(...)` blocking, or `ctx.objectSendClient(...)` async). Children receive only `content` + `actorId`. **No path to forward sandbox config to children.** |
| Code mode | `agent/lib/code-mode.ts:1-9` | V8 isolate (`createNodeIsolateDriver()`) sandboxes generated code for tools in `codeModeToolNames`. Module-global driver — no per-request config. |

**Key takeaway:** Tools today are 100% in-process — `simulateLatency`, `getTime`, `getWeather`, etc. No filesystem, no shell, no isolation beyond V8 isolate for code-mode. Adding sandbox = new tool category + new lifecycle state in AgentSession VO.

---

## 3. Options investigated (NONE chosen yet)

### Option A — Rivet `sandbox-agent`

**Assistant's lean (updated 2026-04-20):** **rejected as isomorphic SDK layer.** Could be reconsidered *only* for a future "delegate to Claude Code as a real subagent" feature.

Skill at `.claude/skills/sandbox-agent/` and `.agents/skills/sandbox-agent/`. Repo: <https://github.com/rivet-dev/sandbox-agent>.

**What it is:** A Rust daemon that runs *inside* a sandbox, spawns coding-agent CLIs (Claude Code, Codex, OpenCode, Amp, Cursor, Pi) as subprocesses, and exposes a universal HTTP/SSE API.

**How its "unified API" actually works — important to understand clearly:**

Two layers, NOT a provisioning abstraction:

1. **Provider adapters** (`sandbox-agent/local`, `/e2b`, `/daytona`, `/docker`, `/vercel`, `/cloudflare`) — each a tiny shim that uses the provider's **own native SDK** (`@e2b/code-interpreter`, `@daytonaio/sdk`, `dockerode`, `child_process.spawn`) to:
   1. Create the underlying compute
   2. Install the `sandbox-agent` Rust binary inside it (or use a pre-baked image/template)
   3. Start the server on a port and return `{ baseUrl, sandboxId }`
2. **Uniform HTTP client** (`SandboxAgent` class) — once the Rust server is running inside the sandbox, the SDK speaks a fixed REST/WS schema: `/v1/fs/*`, `/v1/processes/*`, `/v1/desktop/*`. These calls are identical regardless of provider.

**What's actually unified vs passthrough:**

| Unified (truly isomorphic) | Passthrough (provider-defined) |
|---|---|
| Filesystem CRUD | Pause/resume semantics (E2B yes, local no) |
| Process lifecycle + logs (`createProcess`, `list/get/stop/kill/delete`, log streaming, WS terminal) | Snapshot/restore (each provider's own) |
| One-shot exec (`runProcess`) | Port forwarding — **no API**; use provider native |
| Desktop input (Linux + `install desktop`) | Sandbox ID semantics (E2B reconnects → resume; Docker → new container) |
| Health/inspector | Persistence of sandbox state |

**Why rejected for our narrow goal:**

- Wrong abstraction layer — it orchestrates *coding agents*. We have our own custom agent loop. Its README explicitly says "use Vercel AI SDK if you want to implement your own agent from scratch."
- The `/v1/processes/*` and `/v1/fs/*` endpoints CAN be used standalone (no agent needed — agents are lazy-installed only on `createSession`), but that's ~5% of its surface area; rest is unrelated complexity.
- **Sidecar-only deployment.** You still need E2B SDK / Daytona SDK / Docker SDK to provision; sandbox-agent does not abstract that away. It's a uniform HTTP shim *inside* a box you already own.
- **No portable resume primitive.** `pauseSandbox()` is a provider passthrough; no `serialize_session_state` / `resume(state)` pair (which is exactly what Restate VO recovery would need if we ever wanted it).
- **Job registry is RAM on the Rust server.** `manage-sessions.md`: "sessions stored in memory only … lost on server restart." Survives an E2B pause/resume (memory snapshot), does NOT survive a local server kill or a fresh sandbox.
- Pre-1.0 (`v0.4.x`), 3 months old (created Jan 2026), 1.3k stars, 79 open issues, recent commits include one literally titled `"lol"`.
- Open issues skew toward UI/TUI polish, not core stability. Permissions/HITL handler bugs (#173) and missing abort/cancel turn endpoint (#136) suggest the session API is still settling.
- Adds an HTTP hop for local dev where `child_process.spawn` + `fs/promises` would be direct and ~10× faster for frequent status polls.

### Option B — ComputeSDK

Repo: <https://github.com/computesdk/computesdk> · TS-first, MIT, 169★, active.

**Assistant's lean (updated 2026-04-20):** **rejected for our goal.** Two fundamentally different products share a name — neither half fits us.

**Providers:** E2B, Modal, Daytona, Railway, Runloop, Vercel, Cloudflare, CodeSandbox, HopX, **just-bash (local with virtual fs)**, Docker (local with real container).

**Surface:** `sandbox.create / getById / list / destroy`, `runCode`, `runCommand`, `filesystem.{readFile, writeFile, mkdir, readdir, exists, remove}`. Has `getById` — exact "sticky sandbox by session ID" primitive we'd want.

**Two worlds, not interchangeable:**

**World A — Provider adapters** (`@computesdk/e2b`, `/daytona`, `/docker`, `/modal`, `/just-bash`, …)

`runCommand({ background: true })` is implemented as `nohup <cmd> > /dev/null 2>&1 &` — one-shot fire-and-forget. Verified at `packages/e2b/src/index.ts:264-266`, `packages/daytona/src/index.ts:~283`, `packages/modal/src/index.ts:333-335`. You get: no PID, no handle, no list, no kill, no logs, no reattach. Logs go to `/dev/null`. `packages/just-bash/src/index.ts:66` stores sandboxes in a module-local `Map` — no persistence. `packages/docker/src/index.ts` uses `container.exec` with no background path at all. The `packages/cmd/src/commands/process.ts` helpers (`ps`, `kill`, `pkill`) are just Command-tuple builders you feed back into `runCommand` — i.e., you shell out to `kill $PID`. No first-class API.

**World B — ComputeSDK hosted sandbox runtime** (`sandbox-xxx.sandbox.computesdk.com`, via the `Sandbox` client class in `packages/computesdk/src/client/*`)

Proper: `sandbox.terminal.create()` → `terminal.command.run(cmd, { background: true })` returns `{ cmdId, terminalId, status, stdout, stderr, exitCode }`. Reattach via `sandbox.terminal.retrieve(id)` + `terminal.command.retrieve(cmdId)`. Managed `server` primitive with `restart_policy`, `health_check`, port URLs. `signal` service fires events when a port binds. Cleanly designed for `npm run dev`-style workloads.

**But World B only works when the sandbox IS ComputeSDK's own hosted service.** Not E2B. Not Daytona. Not Docker. Not local. It defeats the "truly local" requirement outright.

**Local options (both fail the "real host machine" bar):**
- `@computesdk/just-bash` — zero-config, **in-memory virtual fs**, optional pyodide-Python. Not your real disk. Limitation: virtual fs not inspectable from host IDE.
- `@computesdk/docker` — real container, but isolated from host. Not "this machine."

**Verdict:** adapters are unusable for long-running processes; hosted is ineligible for local. Also — **Mastra Workspace is built on top of ComputeSDK under the hood** (per their sandbox docs: *"Built-in providers (via ComputeSDK)"*), so if we pick Mastra we get ComputeSDK's provider breadth anyway with a better ergonomic wrapper.

### Option C — In-house abstraction modeled on OpenAI's Agents SDK

Build a thin TS abstraction (~200 LOC) following OpenAI's pattern. Day-1 providers: **local** (subprocess + host /tmp) + **E2B** (`@e2b/code-interpreter`). Add Daytona later if needed.

**Why this wins:**
- Maximum control over resume semantics (critical for Restate VO recovery)
- Tiny surface area (3-method client, verb-based session, discriminated-union state)
- E2B for prod has best pause/resume of memory + FS, $0.000014–$0.000112/vCPU-s, ~1s wake from pause, no max-lifetime when paused
- Local for dev = inspectable host /tmp + child_process
- Future provider adds = ~50 LOC each

### Option D — Mastra Workspace (`@mastra/core/workspace`) — **LEADING CANDIDATE**

Repo: <https://github.com/mastra-ai/mastra> · `@mastra/core` v1.25.0 (2026-04-15) · provider packages `@mastra/e2b` 0.1.2, `@mastra/daytona` 0.2.1, `@mastra/blaxel` 0.2.1.

**What it is:** the closest prior art to what we want. A `Workspace` primitive that composes five layers; we'd use three:

- **`WorkspaceSandbox`** — abstract base `MastraSandbox` with subclasses `LocalSandbox / E2BSandbox / DaytonaSandbox / BlaxelSandbox / DockerSandbox`. Uniform surface: `executeCommand`, `processes.spawn/list/get/kill`, `mount`, lifecycle.
- **`WorkspaceFilesystem`** — `LocalFilesystem / S3Filesystem / GCSFilesystem / AgentFSFilesystem` + `CompositeFilesystem` for mount-style composition. Contained mode (basePath jail), allowedPaths, read-only mode.
- **Skills** — follows the open [Agent Skills spec](https://agentskills.io) (SKILL.md + references/ + scripts/). Three tools: `skill`, `skill_read`, `skill_search`, with BM25/vector indexing. **Directly matches our existing `.claude/skills/` + `.agents/skills/` layout** — drop-in reuse.
- (unused for us: LSP inspection + Search — separate primitives.)

**Truly local:** yes. `LocalSandbox` uses `execa` against the host; real disk under `./.sandbox` by default (configurable via `workingDirectory`). Optional OS isolation via `seatbelt` (macOS `sandbox-exec`) / `bwrap` (Linux bubblewrap).

**Long-running process API (verified from `/reference/workspace/process-manager`):**

- `sandbox.processes.spawn(command, options?) → ProcessHandle` — returns immediately
- `ProcessHandle`: `{ pid, stdout (accumulated), stderr (accumulated), exitCode, command, reader, writer, wait({onStdout,onStderr}?), kill(), sendStdin(data) }`
- `sandbox.processes.list() → ProcessInfo[]` — `{ pid, command, running, exitCode }`
- `sandbox.processes.get(pid) → ProcessHandle | undefined`
- `sandbox.processes.kill(pid) → boolean`
- Dual log handling: live `onStdout/onStderr` callbacks AND accumulated `handle.stdout/stderr` properties
- `CommandResult` from `wait()`: `{ success, exitCode, stdout, stderr, executionTimeMs, timedOut, killed }`
- `reader`/`writer` Node streams → JSON-RPC / LSP / MCP-server-in-sandbox works out of the box
- Abort-signal control: processes can inherit agent's signal, use custom, or persist after disconnect via `null`/`false`

**Swap-providers ergonomic:** one type change downstream (all callers just use `WorkspaceSandbox` methods). Construction sites still branch per-provider because constructor options differ (`E2BSandbox({ template, apiKey })` vs `LocalSandbox({ workingDirectory, isolation })`).

**Known limitations (none are blockers for our day-1 scope):**
- **Local provider does not persist PIDs across Node restart.** `LocalProcessManager` tracks `_tracked: Map<string, ProcessHandle>` in-memory (`packages/core/src/workspace/sandbox/local-process-manager.ts`). If our Node process crashes, children may survive as orphans but the SDK cannot reattach by PID. Cloud providers (E2B/Daytona/Blaxel) effectively reattach because state lives on their server and `findExistingSandbox` reconnects. **This is the same failure mode every other option has — not unique to Mastra, and we've deferred it (§7.5).**
- **Fat dependency footprint.** Pulling `@mastra/core` drags in `@ai-sdk/*` (v5+v6 aliased), `@modelcontextprotocol/sdk`, `hono`, `ajv`, `ws`, `js-tiktoken`, `radash`, etc. No `@mastra/workspace-core` split today. We run TanStack AI — need to verify no `ai-sdk` version collision during spike.
- **No uniform `getUrl(port)`.** Drop to `sandbox.e2b.getHost(port)` per-provider escape hatches. Acceptable — we don't need port URLs day 1.
- **Mastra itself builds on ComputeSDK** under the hood (per their sandbox interface docs: *"Built-in providers (via ComputeSDK)"*) — means we get ComputeSDK's provider breadth with a better ergonomic wrapper on top.

**Why this now leads:**
1. Uniform fs + process surface, real (not nohup-hack), local-is-really-local — all three goals met in one dependency.
2. **Skills support is a bonus** — we already ship `.claude/skills/` + `.agents/skills/` in the repo; Mastra's SKILL.md format matches. ~500–1000 LOC of tool plumbing we don't write.
3. `Workspace({ filesystem, sandbox, skills })` is standalone — **usable without Mastra's agent harness**. We keep our own agent loop + Restate VO integration.
4. `MastraSandbox` / `WorkspaceFilesystem` interface is also the right shape to **crib directly** if the spike fails — a fallback Option C would just reimplement it in ~200 LOC.

**Fallback trigger:** if the spike hits `ai-sdk` dep-graph collisions, Mastra-required-for-Mastra-Workspace surprises, or blocking bugs — exit to in-house (Option C) using Mastra's interface as the spec.

---

## 4. OpenAI Agents SDK pattern (the gold-standard reference)

**Verified directly from source** at <https://github.com/openai/openai-agents-python/tree/main/src/agents/sandbox>. Files read: `session/sandbox_client.py`, `session/base_sandbox_session.py`, `sandboxes/unix_local.py`, `capabilities/shell.py`, `capabilities/filesystem.py`.

### Three small abstractions

```ts
// 1. Provider seam — 5 methods total
abstract class BaseSandboxClient<Options> {
  backend_id: string;
  supports_default_options: boolean;

  abstract create(args: { snapshot?, manifest?, options }): Promise<SandboxSession>;
  abstract delete(session): Promise<void>;
  abstract resume(state: SandboxSessionState): Promise<SandboxSession>;
  serialize_session_state(state): JsonObject;
  deserialize_session_state(payload): SandboxSessionState;
}

// 2. Live session — verb interface, no agent stuff
abstract class BaseSandboxSession {
  state: SandboxSessionState;          // includes sandbox-id, manifest, snapshot

  // process
  exec(...cmd, opts?): Promise<{stdout, stderr, exit_code}>;
  pty_exec_start(...cmd, opts?): Promise<PtyExecUpdate>;
  pty_write_stdin(opts): Promise<PtyExecUpdate>;
  pty_terminate_all(): Promise<void>;

  // filesystem
  ls(path, opts?): Promise<FileEntry[]>;
  read(path, opts?): Promise<ReadableStream>;
  write(path, data, opts?): Promise<void>;
  mkdir(path, opts?): Promise<void>;
  rm(path, opts?): Promise<void>;

  // workspace state (tar streams)
  persist_workspace(): Promise<ReadableStream>;
  hydrate_workspace(stream): Promise<void>;
  apply_manifest(opts?): Promise<MaterializationResult>;

  // lifecycle / network
  start(): Promise<void>;
  stop(): Promise<void>;
  running(): Promise<boolean>;
  resolve_exposed_port(port: number): Promise<ExposedPortEndpoint>;
  supports_pty(): boolean;
}

// 3. Capabilities — late-bound to a session, return Tool[] for the LLM
class Shell extends Capability {
  bind(session) { this.session = session; }
  tools(): Tool[] {
    return [
      new ExecCommandTool(this.session, this.run_as),
      this.session.supports_pty() ? new WriteStdinTool(this.session) : null,
    ].filter(Boolean);
  }
}

class Filesystem extends Capability {
  tools(): Tool[] {
    return [
      new ViewImageTool(this.session, this.run_as),
      new SandboxApplyPatchTool(this.session, this.run_as),  // NOT raw read/write
    ];
  }
}
```

### What the LLM sees vs what executes

**Important design choice:** OpenAI does NOT give the LLM raw `read_file` / `write_file`.

| LLM-facing tool | What it does |
|---|---|
| `ExecCommandTool` (Shell) | Forwards to `session.exec(...)`. Used for `cat`, `ls`, `grep`, etc. |
| `WriteStdinTool` (Shell) | For PTY interactive sessions. |
| `ViewImageTool` (Filesystem) | Returns image bytes back as vision input. |
| `SandboxApplyPatchTool` (Filesystem) | Structured "apply_patch" diff format — model emits a unified-diff-ish patch, tool parses + applies via `session.read/write/rm`. |

The LLM reads files via `cat` (Shell), edits files via `apply_patch` (structured diff). Raw write is internal-only — never exposed to the model.

### Resolution order (the key piece for resume)

In `runtime_session_manager.py` → `_create_resources(...)`:

1. **Live `sandbox_config.session` passed in** → use it directly. `owns_session=False` (won't be deleted on cleanup).
2. **Resumed payload from `RunState`** → look up by agent name/identity key in prior `_sandbox` blob. If hit: `client.deserialize_session_state(payload)` → `client.resume(state)`.
3. **Explicit `sandbox_config.session_state`** → same path, caller-supplied.
4. **Fresh** → resolve manifest, apply capabilities, `client.create(...)`.

On cleanup, `serialize_resume_state()` returns `{backend_id, current_agent_key, current_agent_name, session_state, sessions_by_agent}`, written back onto the streaming `RunResult._sandbox_resume_state` for the next turn.

**Maps 1:1 to Restate VO recovery.** Store the state blob in VO K/V, on next turn `client.resume()` it. If reattach fails inside `resume()`, providers fall back to recreate + `hydrate_workspace(snapshot)`.

### Provider distribution

All in-tree, shipped as pip extras:
- Built-in: `src/agents/sandbox/sandboxes/{unix_local.py, docker.py}`
- Extensions: `src/agents/extensions/sandbox/{e2b,daytona,modal,blaxel,cloudflare,runloop,vercel}/sandbox.py`
- Install: `pip install openai-agents[e2b]`, `[daytona]`, etc. — provider SDK becomes optional dependency.

---

## 5. Provider economics (April 2026 data)

| Provider | Cold start | Idle/hibernate | Wake cost | Max lifetime | Pricing |
|---|---|---|---|---|---|
| **E2B** | 150–200 ms (Firecracker) | Default 5 min timeout; explicit `pause()` snapshots FS+memory | ~1 s resume | 24 h continuous; **paused has no TTL** | $0.000014–$0.000112/vCPU-s + $0.0000045/GiB-s. Hobby $100 credit, 20 concurrent. |
| **Daytona** | <90 ms (advertised + verified) | Auto-stop after 15 min idle (configurable) | Fast restart, FS preserved | Configurable | $0.0504/vCPU-hr + $0.0162/GiB-hr. $200 free compute credit, no CC. |
| **Modal** | Hundreds of ms | No hibernate; FS snapshots indefinite, dir 30 d (beta), memory 7 d (alpha) | Memory snap drops `import torch` from ~1 s to ~0.7 s | 5 min default, **24 h max** | Sandbox tier $0.00003942/core-s + $0.00000672/GiB-s. **3× general tier — easy to mis-estimate.** |
| **Vercel Sandbox** | "Milliseconds" (Firecracker) | 5 min default, `extendTimeout()` available; Persistent Sandboxes (beta) auto-save | N/A | **5 h hard cap (Pro), single region (`iad1`)** | Active CPU $0.128/hr (only counts CPU, not I/O wait), Memory $0.0212/GB-hr. |
| **Cloudflare Sandbox** | Single-digit ms (DO wake) + hundreds of ms container boot | 10 min default `sleepAfter` (configurable); DO scale-to-zero | Single-digit ms | Indefinite via DO model | $0.000020/vCPU-s + $0.0000025/GiB-s. Requires Workers Paid ($5/mo). **GA mid-2026.** |
| **Local** (subprocess) | Instant | None | N/A | N/A | Free. No isolation. |

**Best-fit summary:**
- Short-lived tool calls (sec): Daytona or Cloudflare
- Long-lived workspaces (min–hr): **E2B** (true pause/resume, no max-lifetime when paused)
- Cost efficiency at scale: Vercel (Active CPU billing, I/O free) or Cloudflare (scale-to-zero)
- Local-Docker parity: Modal (full Linux, region pinning) — but Sandbox-tier pricing is steep

**Assistant's lean (not agreed):** E2B + local would cover dev + prod with the smallest surface. Daytona is the alternative if sub-100ms cold start matters. Vercel / Modal / Cloudflare have specific footguns (5h cap, 3× pricing, GA mid-2026 respectively). Final pick is open.

---

## 6. Sandbox reuse pattern (universal)

All real options converge on the same pattern: **sticky sandbox keyed by an opaque ID**.

For Restate VOs, the natural mapping:
- `AgentSession VO key = sandbox session-id` (stored in VO K/V)
- On every turn, wrap `client.resume(state)` in `ctx.run("ensure-sandbox", ...)` so the journal records the reattach
- If reattach fails, fall back to `client.create(...)` + `hydrate_workspace(snapshot)`
- Restate journal handles idempotency on replay

```ts
// inside AgentSession VO message handler
const sandboxState = await ctx.get<SandboxSessionState>("sandbox");

const session = await ctx.run("ensure-sandbox", async () => {
  if (sandboxState) return await client.resume(sandboxState);
  const fresh = await client.create({ manifest: defaultManifest });
  return fresh;
});

// persist session-id back to VO state on first turn
if (!sandboxState) {
  await ctx.set("sandbox", session.state);
}

// tool calls — each exec is its own ctx.run for journaling
const result = await ctx.run(`exec:${callIdx}`, () =>
  session.exec("git", "clone", repoUrl, "/workspace/repo")
);
```

---

## 7. Background jobs design

### Why a separate concept

Sandbox = transient handle. Long-running processes (`npm run dev`, `pytest --watch`, training jobs) have lifetimes that span many agent turns. Their state needs durable tracking independent of any single tool call.

### Dual-VO design

```
AgentSession VO state:
  sandboxId         ← transient handle, recreated on resume
  ...other session state

SandboxJobs VO (keyed by sandboxId):
  processes: {
    "proc_1": { command: "npm run dev", pid: 12345, status: "running", port: 3000, startedAt: ... },
    "proc_2": { command: "pytest --watch", pid: 12399, status: "running", startedAt: ... },
  },
  ports: { 3000: "dev-server", 8080: "preview" },
}
```

### Tool surface split

| Tool | Path | Why |
|---|---|---|
| `bash` (one-shot exec) | Direct via `ctx.run` in AgentSession | Hot path, no VO hop |
| `read_file`, `apply_patch`, `ls` | Direct via `ctx.run` in AgentSession | Hot path |
| `start_background_process` | SandboxJobs VO | Needs durable lifecycle tracking |
| `check_process_status` | SandboxJobs VO | Reads tracked state |
| `stop_process`, `kill_process` | SandboxJobs VO | Needs single-writer + state update |
| `list_processes` | SandboxJobs VO | Operator-visible job state |
| `register_exposed_port` | SandboxJobs VO | Coordinated with port reservation |

**Why NOT "reads bypass VO, writes go through VO":**
- Bash IS a write — `cat foo > bar`, `npm install`, `pytest` (snapshot files). The model can't reliably distinguish read-only commands.
- Race example: (direct) `cat foo.txt` → (VO) `apply_patch foo.txt` → (direct) `cat foo.txt` could see either version depending on race.
- Cleaner formulation: **ephemeral ops vs durable jobs**, not reads vs writes.

### When SandboxJobs VO is overkill

If the agent never starts long-running processes (just one-shot scripts, builds, tests that complete inline), **skip it**. Just use `AgentSession + ctx.run` and store everything in session K/V state. The Jobs VO is only worth its weight when processes outlive the turn that started them.

---

## 7.5 Update (2026-04-20): Durability is provider-differentiated — verified from source + upstream SDKs + Mastra GitHub

**Decision:** durability is **not a uniform property** — each provider has its own lifetime contract, and that's correct. Three parallel deep-dive investigations (Mastra source, E2B source+docs+issues, Daytona source+docs+issues, Mastra GitHub) validated and corrected the earlier analysis. Day-1 scope:

- **Local = ephemeral by design.** If Rekn dies, subprocesses die. Matches every local dev tool (Codex, Cursor). No durability promise, no VO reattach needed.
- **E2B = durable *running* sandbox + in-flight PIDs; lossy on resume.** Pause is VM memory snapshot → process state preserved. But `commands.connect(pid)` has **no offset param and no server buffer** → any output during downtime is lost unless the spawn command teed to a file. Plus three open E2B bugs make this brittle (see gotchas).
- **Daytona = durable *sessions + server-side logs*; NOT durable across `stop()`.** `getSessionCommandLogs` HTTP variant returns **full accumulated log buffer** on reattach — best-in-class backfill. But `stop()` → `start()` **kills all PIDs** (container halt, not memory snapshot); only session records + log history survive. Mastra's wrapper does not use `listSessions()` — needs a ~300-line shim.

### Smoking gun: this is intentional, not a bug

[**PR #13592 feat(daytona): add PTY-based process reconnection**](https://github.com/mastra-ai/mastra/pull/13592) — CLOSED without merging. Implements exactly what we need (81/81 tests passing). Author closed it after reviewer pushback: *"in a Mastra-managed sandbox, there isn't a clear use case for discovering processes we didn't spawn."* So:

- The in-memory `_tracked`-only design is **intentional**; no upstream fix is coming on any roadmap.
- The reference implementation exists in that closed PR — usable as a template for our own subclass.
- Mastra's durability story stops at **sandbox-level reconnect** ([PR #14175 retryOnDead](https://github.com/mastra-ai/mastra/pull/14175)); process-level reattach is out-of-scope.
- Mastra's parallel "durable agents" work ([PR #12557 open](https://github.com/mastra-ai/mastra/pull/12557), [PR #15307 merged](https://github.com/mastra-ai/mastra/pull/15307)) is **agent-level re-dispatch**, not sandbox-process-reattach. A running agent that was mid-command when the server died gets marked failed and retried from scratch.

### Validated reattach matrix (corrected from earlier draft)

| | Local (`@mastra/core`) | E2B (`@mastra/e2b`) | Daytona (`@mastra/daytona`) |
|---|---|---|---|
| **Spawn primitive** | `execa({detached:true, stdio:"pipe"})`, no `unref()` | `e2b.commands.run(cmd, {background:true, timeoutMs: 0})` — **must pass `timeoutMs: 0`** | `createSession` + `executeSessionCommand({runAsync:true})` + `getSessionCommandLogs` WS stream |
| **Subprocess survives Rekn exit?** | macOS/none: orphans to init (racy SIGPIPE if chatty); Linux/bwrap: **no** (`--die-with-parent`). Expected ephemeral. | **Yes** — pause = VM memory snapshot; process frozen with VM. Paused sandboxes retained indefinitely + free. | **Yes** while sandbox stays `Started`. **No** across `stop()` — stop clears memory, PIDs die, filesystem persists. |
| **`list()` source of truth** | `_tracked` Map (in-memory) | **E2B server RPC** `commands.list()` — but **bugged after autoPause+resume** ([#1031 open](https://github.com/e2b-dev/E2B/issues/1031)) | `_tracked` Map. **Daytona SDK has `process.listSessions()` with full command metadata** — Mastra adapter doesn't call it ([PR #13592 closed](https://github.com/mastra-ai/mastra/pull/13592)) |
| **`get(pid)` reattach via Mastra wrapper** | No | **Yes** via `e2b.commands.connect(pid)` in `E2BProcessManager.get()` | **No** — base class only. Must bypass Mastra and call raw SDK. |
| **Output-stream backfill on reattach** | N/A | **None** — `commands.connect` has no offset/from-timestamp param (verified at RPC level `index.mjs:3186`); server does NOT buffer history. **`tee`-to-file required.** | **Yes, full** — HTTP `getSessionCommandLogs(sid, cid)` returns full accumulated output from process start. No offset/pagination → track `bytesFlushedToDurableStream` client-side to dedupe. |
| **Idle lifecycle** | N/A | Default 5 min wall-clock timeout (NOT idle). Mastra sets `autoPause:true`, `autoResume:false` — paused sandbox wakes only on explicit `Sandbox.connect(id)`. Max single run: **24h Pro / 1h Hobby**. | Default **15 min `autoStopInterval`** — *"triggers even if there are internal processes running"*, so a dev server alone does NOT keep it alive. Must call `refreshActivity()` on a timer or set `autoStopInterval: 0`. Auto-archive after 7 days stopped. |
| **Cost when idle** | N/A | Paused = free, Running = $0.05/hr/vCPU | Stopped = disk storage only ($0.0001/GiB-hr), Running = $0.05/vCPU-hr + $0.016/GiB-RAM-hr. No separate "paused" rate. |
| **Rekn fit** | Perfect for dev + single-session jobs. No work needed. | Durable with caveats. VO K/V = source of truth (do NOT trust `commands.list()` after resume). Tee stdout to file at spawn for backfill. Bypass `retryOnDead`. Re-assert `setTimeout` + `autoPause` on every reconnect (bug #875). | Durable with shim. VO stores `{sandboxId, sessionId, cmdId, sandboxEpoch, bytesFlushed}`. On reattach: one HTTP call for full log backfill, then WS `?follow=true` for live tail. Invalidate `cmdId` across `sandbox.state = Stopped` transitions. |

### Critical gotchas (source-cited)

**Local (`@mastra/core/workspace`)**
1. `LocalProcessHandle._tracked` is in-memory per Node process. `chunk-DNLZ6XAZ.js:2789` (spawn populates), `:2793` (list reads). `destroy()` at `:3711` kills tracked procs but **is not wired to SIGTERM**. Fine — we accept ephemeral.
2. Execa `detached:true` + no `unref()` → execa skips signal-exit cleanup (`execa/lib/terminate/cleanup.js:5-8`). Procs may orphan (macOS/none) or die from SIGPIPE (chatty stdio) or get killed via bwrap's `--die-with-parent` on Linux (`chunk-DNLZ6XAZ.js:3569`). All outcomes fine for ephemeral.

**E2B (`@mastra/e2b` + `e2b@2.19.0`)**
3. **Must pass `timeoutMs: 0`** on background spawns. Default stream timeout is 60s (`e2b/dist/index.mjs:3037`) — envd cleans up tracking afterwards and `connect(pid)` subsequently fails. [Issue #1074](https://github.com/e2b-dev/E2B/issues/1074), [PR #1229](https://github.com/e2b-dev/E2B/pull/1229).
4. **[Open bug #1031](https://github.com/e2b-dev/E2B/issues/1031):** after autoPause+resume, `commands.list()` returns `[]` even while processes run. → **Don't rely on list for recovery**; trust VO K/V `{sandboxId, pid}` and call `connect(pid)` directly.
5. **[Open bug #875](https://github.com/e2b-dev/E2B/issues/875):** `Sandbox.connect` silently drops `autoPause` lifecycle. Rekn must re-assert `setTimeout` + `autoPause` lifecycle after every reconnect.
6. **No offset/history on `commands.connect`.** Source: `e2b/dist/index.mjs:3186` — RPC request takes only `{process.selector.pid}`. Server does not buffer historic stdout. → Tee-to-file at spawn is **mandatory**, not optional.
7. **`setTimeout` is wall-clock, not idle.** Running processes don't extend lifetime. Rekn must refresh proactively.
8. **[Issue #1055](https://github.com/e2b-dev/E2B/issues/1055):** `connect` without explicit `timeoutMs` resets sandbox timeout to 5-min default. Always pass explicit value.
9. **Mastra's `retryOnDead`** creates a new sandbox if logical-id lookup misses, breaking `{sandboxId, pid}` continuity. → Rekn durability layer should bypass Mastra's logical-id layer and call raw `Sandbox.connect(sandboxId)` on VO replay.

**Daytona (`@mastra/daytona` + `@daytonaio/sdk@0.143.0`)**
10. **`stop()` → `start()` kills all PIDs.** Daytona docs: *"Stopped sandboxes maintain filesystem persistence while their memory state is cleared."* Old `cmdId`s become zombies with final exit codes. → Key each `cmdId` with a sandbox **epoch** (counter that increments on every `start`); invalidate on `state = Stopped`.
11. **Auto-stop at 15 min doesn't reset on internal activity.** A running dev server alone won't keep the sandbox alive — must call `refreshActivity()` on a timer or set `autoStopInterval: 0` (pay-to-keep-alive).
12. **`DaytonaProcessManager.list()` iterates `_tracked` only** (`@mastra/daytona/dist/index.js:395-406`). Daytona SDK has `process.listSessions()` with full `Session.commands` metadata — **Mastra doesn't call it**. Shim must call raw SDK directly via `sandbox.daytona.process.listSessions()`.
13. **No offset/pagination on `getSessionCommandLogs`.** HTTP variant returns full accumulated output in one shot. Client must track `bytesFlushedToDurableStream` to dedupe on reattach.
14. **`deleteSession` signal semantics undocumented.** For graceful shutdown, send SIGTERM via `sendSessionCommandInput(sid, cid, "\x03")` + poll `getSessionCommand.exitCode` before falling back to `deleteSession`.
15. **[Issue #4230](https://github.com/daytonaio/daytona/issues/4230)** (closed, filed by this user): `executeSessionCommand` hangs on heredocs and long subprocesses. Use `runAsync:true` + `getSessionCommandLogs` rather than synchronous waits.
16. **[Issue #2510](https://github.com/daytonaio/daytona/issues/2510)** (open): log-streaming WS leaks after sandbox auto-delete. Rekn must close WS on VO destroy.

### Concrete durable-spawn patterns

**E2B durable background spawn (bypass Mastra, raw SDK):**
```ts
const handle = await sandbox.commands.run(
  `sh -c 'exec ${userCmd} > /tmp/rekn/${jobId}.log 2>&1'`,
  { background: true, timeoutMs: 0 },  // timeoutMs:0 critical
);
await ctx.set(`job:${jobId}`, {
  sandboxId: sandbox.sandboxId,
  pid: handle.pid,
  logPath: `/tmp/rekn/${jobId}.log`,
  bytesFlushed: 0,
});
```

**E2B reattach on VO replay:**
```ts
const sandbox = await Sandbox.connect(job.sandboxId, { timeoutMs: TTL });
await sandbox.setTimeout(TTL);  // re-assert — #875 drops it
// backfill via file tail (stream connect has no history)
const tail = await sandbox.commands.run(
  `tail -c +${job.bytesFlushed + 1} -f ${job.logPath}`,
  { onStdout: writeToDurableStream, timeoutMs: 0 },
);
// optionally also subscribe live via commands.connect for structured events
```

**Daytona durable background spawn (bypass Mastra, raw SDK):**
```ts
const session = await sandbox.process.createSession(`rekn-${jobId}`);
const { cmdId } = await sandbox.process.executeSessionCommand(`rekn-${jobId}`, {
  command: userCmd,
  runAsync: true,
});
await ctx.set(`job:${jobId}`, {
  sandboxId: sandbox.id,
  sessionId: `rekn-${jobId}`,
  cmdId,
  sandboxEpoch: await getEpoch(sandbox),  // from our own start-count counter
  bytesFlushed: 0,
});
```

**Daytona reattach on VO replay:**
```ts
const sandbox = await daytona.get(job.sandboxId);
if (sandbox.state === "Stopped") await sandbox.start();
if ((await getEpoch(sandbox)) !== job.sandboxEpoch) {
  // PID dead across stop/start — mark job failed or respawn
}
// HTTP one-shot: returns full accumulated log
const full = await sandbox.process.getSessionCommandLogs(job.sessionId, job.cmdId);
const delta = full.slice(job.bytesFlushed);
await writeToDurableStream(delta);
await ctx.set(...job, bytesFlushed: full.length);
// Then WS follow for live
await sandbox.process.getSessionCommandLogs(
  job.sessionId, job.cmdId,
  writeStdoutToDurableStream, writeStderrToDurableStream,
);
```

### When to revisit durability contract

Add a dedicated `SandboxJobs` VO + the shims above only when product promises:
- Background jobs outlive the triggering session ("kick off a 2h build, come back tomorrow")
- Live process list visible in the UI across Rekn restarts
- "My dev server stays up across server restarts" as a user-visible guarantee

Day-1 POC can skip all of this — accept ephemeral across restart, document it, ship.

---

## 8. Restate capabilities & constraints (cited)

**Sources:**
- [Restate — Journaling Results / Long-Running Operations](https://docs.restate.dev/develop/ts/journaling-results)
- [Restate — Scheduling & Timers](https://docs.restate.dev/develop/java/durable-timers)
- [Restate — Workflows](https://docs.restate.dev/develop/java/workflows/)
- [Restate — Awakeables](https://docs.restate.dev/develop/go/awakeables/)

### What Restate gives us

- **Virtual Objects** are stateful actors with single-writer semantics — only one invocation processes at a time per VO key. Other invocations queue.
- **`ctx.run(name, fn)`** journals the result. On replay, returns the cached result instead of re-executing. Idempotent by step name + journal position.
- **K/V state** per VO (`ctx.get` / `ctx.set`) is durable across replays.
- **Object clients** (`ctx.objectClient` blocking, `ctx.objectSendClient` async) for cross-VO calls.
- **Awakeables** for external completion signals.
- **Delayed messages** for time-based scheduling without blocking.

### Constraints to design around

**1. Default 1-minute inactivity timeout** (configurable):
> "If Restate doesn't receive new journal entries from a service for more than one minute (by default), it will automatically suspend the invocation and retry it."
>
> "you can adjust the service's inactivity timeout and abort timeout settings to accommodate longer execution times."

LLM calls and long shell commands are common reasons to extend it.

**2. Long sleeps in VO handlers are an anti-pattern:**
> "If you sleep in an exclusive handler in a Virtual Object, all other calls to this object will be queued. You need to keep the deployment version until the invocation completes, so for long sleeps, it's recommended to break this up into multiple handlers that call each other with delayed messages."
>
> "Virtual Objects only process a single invocation at a time, so the Virtual Object will be blocked while waiting on an awakeable to be resolved."

**3. Deployment versioning** — long-running invocations force you to keep old service versions live until they finish. A 30-min build = can't roll forward for 30 min.

**4. Implication for SandboxJobs VO:** the VO methods themselves should be FAST (start a process, query status, kill — all sub-second). The actual long-running process runs INSIDE the sandbox provider, not inside a VO handler. The VO only stores metadata + lifecycle calls.

```ts
// Good — VO method is fast, process runs in sandbox
async startProcess(ctx, { command }) {
  const sandbox = await client.resume(await ctx.get("sandboxState"));
  const proc = await ctx.run("spawn", () => sandbox.startManagedProcess(command));
  await ctx.set(`proc:${proc.id}`, { command, pid: proc.pid, status: "running" });
  return proc.id;
}

// Bad — VO method blocks for the duration of the process
async runUntilDone(ctx, { command }) {
  const sandbox = await client.resume(...);
  return await sandbox.exec(command);  // 5 minutes blocks the whole VO queue
}
```

---

## 9. Day-1 plan: Mastra Workspace spike (2026-04-20)

> Replaces the earlier sketch. This is a spike plan, not an approved build plan. Exit criteria at the bottom determine whether we continue with Mastra or fall back to an in-house build.

### Spike goal

Prove in ≤1 day that `@mastra/core/workspace` + `@mastra/e2b` can back Rekn's agent tools for a single real use case: "user opens `/home/<user>/work/<project>` in the IDE; agent can read files, write files via apply-patch, run shell commands, and spawn a background dev server — all scoped to that project."

### Per-session config (added to `MessageInput`)

```ts
// packages/contracts/src/agent-session-message.ts
export type SandboxConfig =
  | { provider: "local";
      workspaceRoot: string;               // absolute, e.g. "/home/lenovo/work/hyperlab"
      isolation?: "none" | "bwrap" | "seatbelt";
      readOnly?: boolean;
      allowNetwork?: boolean; }
  | { provider: "e2b";
      template?: string;
      workspaceRoot?: string;              // default "/workspace"
      envs?: Record<string, string>; };

// Append to MessageInput
{ ..., sandboxConfig?: SandboxConfig }
```

Client (IDE/UI) sends the absolute project path on the first message. Stored in VO K/V on turn 1, rehydrated thereafter.

### Workspace builder

```ts
// apps/server/src/agent/lib/build-workspace.ts
import { Workspace, LocalFilesystem, LocalSandbox } from "@mastra/core/workspace";
import { E2BSandbox } from "@mastra/e2b";

export function buildWorkspace(cfg: SandboxConfig) {
  if (cfg.provider === "local") {
    return new Workspace({
      filesystem: new LocalFilesystem({
        basePath: cfg.workspaceRoot,
        contained: true,                 // jail fs-tool paths; block ../etc/passwd
        readOnly: cfg.readOnly ?? false,
      }),
      sandbox: new LocalSandbox({
        workingDirectory: cfg.workspaceRoot,
        isolation: cfg.isolation ?? (process.platform === "darwin" ? "seatbelt" : "bwrap"),
        env: { NODE_ENV: "development" },
        nativeSandbox: {
          allowNetwork: cfg.allowNetwork ?? true,   // needed for bun/npm install
          readWritePaths: [],
        },
      }),
      skills: [".claude/skills", ".agents/skills"],
    });
  }
  // cfg.provider === "e2b"
  return new Workspace({
    sandbox: new E2BSandbox({ template: cfg.template, create: { envs: cfg.envs } }),
    // filesystem: routes through sandbox for cloud providers
    skills: [".claude/skills", ".agents/skills"],
  });
}
```

### Restate VO wiring

```ts
// apps/server/src/restate/services/agent-session.ts — message handler
const cfg = await ctx.get<SandboxConfig>("sandboxConfig")
  ?? (input.sandboxConfig
      ? (await ctx.set("sandboxConfig", input.sandboxConfig), input.sandboxConfig)
      : undefined);

const workspace = cfg ? buildWorkspace(cfg) : undefined;

const tools = await buildAgentTools({
  // existing tools ...
  workspace,
  ctx,
});
```

In `build-agent-tools.ts`, each Mastra-workspace tool's `execute` is wrapped in the existing `ctx.run(\`tool:${name}:${idx}\`, ...)` for Restate journaling.

### Tool surface the LLM sees (workspace-relative absolute paths)

```
read_file(path)                     → workspace.filesystem.readFile
write_file(path, content)           → workspace.filesystem.writeFile
apply_patch(patch)                  → parsed, applied via filesystem
ls(path)                            → workspace.filesystem.readdir
execute_command(command)            → workspace.sandbox.executeCommand
start_process(command, opts?)       → workspace.sandbox.processes.spawn
check_process(pid)                  → workspace.sandbox.processes.get
list_processes()                    → workspace.sandbox.processes.list
stop_process(pid)                   → workspace.sandbox.processes.kill
skill(name)                         → workspace skills tool
skill_read(name, ref)               → workspace skills tool
skill_search(query)                 → workspace skills tool
```

Example resolution: LLM emits `read_file({ path: "/package.json" })` → Mastra strips leading `/` and joins against `basePath` → reads `/home/lenovo/work/hyperlab/package.json` on the real disk.

### File layout

```
apps/server/src/agent/lib/
  build-workspace.ts                 NEW — constructs Mastra Workspace from SandboxConfig
  build-agent-tools.ts               EXTEND — register workspace-backed tools

apps/server/src/restate/services/
  agent-session.ts                   EXTEND — read/persist sandboxConfig in VO K/V

packages/contracts/src/
  agent-session-message.ts           EXTEND — SandboxConfig in MessageInput
```

No new workspace package, no new Restate VO. Just extension of existing files.

### Subagent propagation

`createSubagent` in `apps/server/src/agent/lib/system-tools.ts:14-114` currently passes only `content` + `actorId`. Add `sandboxConfig` propagation with **MVP default = child gets its own fresh sandbox** (Option B from the original sketch — cleaner isolation). A `sharedSandbox: true` flag to inherit parent's can come later.

### Tool-level path model

LLM sees **workspace-relative absolute paths** (e.g. `/src/foo.ts`, not `/home/lenovo/work/hyperlab/src/foo.ts`). Mastra's `LocalFilesystem` strips leading `/` and joins against `basePath`. This matches Claude Code's tool contract (absolute paths only, no implicit cwd). Document in tool descriptions: *"paths are absolute under the workspace root."*

### Exit criteria for the spike

Proceed with Mastra if ALL of these pass:

1. **Dep graph clean** — `@mastra/core` installs with no peer-dependency conflicts against current `@ai-sdk/*` versions in `apps/server` and `apps/web`. If v5+v6 aliasing causes TypeScript or runtime surprises, stop.
2. **Tool wrapping clean** — Mastra tool `execute` can be wrapped by our `ctx.run` without fighting Mastra's internal tool-builder. Journal replay works on at least one test (spawn a process, crash mid-turn, resume → ctx.run returns cached).
3. **Isolation verified** — `execute_command('cat /etc/passwd')` is blocked with `isolation: 'bwrap'` (Linux) / `'seatbelt'` (macOS). If the isolation mode doesn't actually restrict, it's a hard blocker for multi-tenant.
4. **Long-running process round trip** — `processes.spawn('bun run dev')`, close the agent turn, next turn `processes.list()` still shows it running. Kill via `processes.kill(pid)`. All within a single Node process lifetime (§7.5 explicitly defers cross-restart).
5. **Skills integration** — `skill_search("rivetkit")` returns hits from `.claude/skills/rivetkit/`. `skill("sandbox-agent")` returns the SKILL.md content.

**Fall back to in-house** if any of (1)–(3) fail. (4)–(5) are nice-to-haves but not blockers; they can be layered in ourselves on top of Mastra or built from scratch.

### Fallback: in-house (Option C), if spike fails

Crib Mastra's interface verbatim, skip the dependency:

```
packages/sandbox/
  src/
    workspace.ts         Workspace { filesystem, sandbox, skills }
    sandbox/
      sandbox.ts         abstract MastraSandbox-shape
      local-sandbox.ts   child_process.spawn + fs/promises, host /tmp
      e2b-sandbox.ts     wraps @e2b/code-interpreter
      process-manager/
        process-manager.ts  base class
        process-handle.ts   pid, stdout, stderr, wait, kill, sendStdin
    filesystem/
      local-filesystem.ts  basePath jail, readOnly, allowedPaths
    skills/
      skills.ts          Agent Skills spec loader (SKILL.md + references)
```

~400–500 LOC total. Interface 1:1 with Mastra so we can swap back later if their deps resolve. Not a new design — a reimplementation of the spike target.

### Estimated spike cost

- Mastra path passes: ~1 day to wire SandboxConfig + build-workspace + tool registration + one manual end-to-end test. Plus ongoing maintenance of one dependency.
- Mastra path fails → in-house: ~3–4 days (write interfaces, local provider, E2B provider, skills loader, tests).

---

### File layout

```
packages/sandbox/                                ← new workspace package
  src/
    client.ts          interface SandboxClient { create, delete, resume, ... }
    session.ts         interface SandboxSession { exec, read, write, ls, ... }
    state.ts           Zod discriminated-union for SandboxSessionState
    capabilities/
      shell.ts         Shell capability → ExecCommandTool
      filesystem.ts    Filesystem capability → ApplyPatchTool, ViewImageTool
    providers/
      local.ts         child_process spawn, host /tmp workspace
      e2b.ts           wraps @e2b/code-interpreter
    apply-patch/
      parse.ts         parse apply_patch diff format
      apply.ts         apply hunks via session.read/write/rm
  package.json         exports the public surface
```

### Restate-side wiring

```
apps/server/src/restate/services/
  agent-session.ts                  ← extend: load/persist sandbox state in K/V
  sandbox-jobs.ts                   ← NEW VO, keyed by sandboxId, holds process metadata

apps/server/src/agent/lib/
  build-agent-tools.ts              ← add Shell + Filesystem capability tools when sandbox present
  system-tools.ts                   ← add startProcess/checkProcess/etc tools that delegate to SandboxJobs VO

apps/server/src/agent/
  sandbox-config.ts                 ← NEW: per-request sandbox config schema (provider, repoUrl?, env?, timeout?)

packages/contracts/src/
  agent-session-message.ts          ← extend MessageInput with optional sandboxConfig field
```

### Per-request shape

```ts
type SandboxConfig = {
  provider: "local" | "e2b";
  workspaceRoot?: string;            // default "/workspace"
  manifest?: {                       // optional initial workspace contents
    files?: Record<string, string>;  // path → content
    repo?: { url: string; ref?: string };
    env?: Record<string, string>;
  };
  // E2B-specific etc behind discriminated union
};
```

Append to `MessageInput`:
```ts
{ ..., sandboxConfig?: SandboxConfig }
```

### Tool surface the LLM sees

```
bash(command, args[], cwd?, timeout?)            → session.exec
read_file(path)                                  → session.read (consumed to text)
apply_patch(patch)                               → parses, applies via session.read/write/rm
ls(path)                                         → session.ls
view_image(path)                                 → session.read → return as image
start_process(command)                           → SandboxJobs VO
check_process(procId)                            → SandboxJobs VO
stop_process(procId)                             → SandboxJobs VO
list_processes()                                 → SandboxJobs VO
expose_port(port, name)                          → SandboxJobs VO + session.resolve_exposed_port
```

### Subagent propagation

`createSubagent` (in `system-tools.ts`) currently passes only `content` + `actorId` to the child VO. Decide:

- **Option A:** child inherits parent's sandbox by default → pass sandbox state to child message; child resumes same sandbox. Multi-writer issue: parent VO and child VO both writing to one sandbox session. Need to think about whether they share a SandboxJobs VO.
- **Option B:** child gets its own sandbox by default → propagate `sandboxConfig` (the spec, not the live state). Cleaner isolation; more cost.

Probably **Option B** for MVP. Add a `sharedSandbox: true` flag in `createSubagent` args later if needed.

---

## 10. Open questions to resolve in next session

### Answered 2026-04-20
1. ~~**Provider lock-in scope** — 2-method or 5-method interface?~~ **Resolved:** use Mastra's interface shape (`WorkspaceSandbox` + `WorkspaceFilesystem` + `SandboxProcessManager`). Day-1 providers = `LocalSandbox` + `E2BSandbox`.
3. ~~**Where does `sandboxConfig` come from** — request field or session state?~~ **Resolved:** request field on first message; persisted to VO K/V; subsequent turns rehydrate from VO. Explicit `sandboxConfig` in a later message overrides (forcing a re-create).

### Still open
2. **Subagent sandbox sharing** — default to fresh-per-child; add `sharedSandbox: true` knob later if needed.
4. **Snapshot frequency** — explicit (agent calls `snapshot()` tool) or automatic? E2B pause is ~4s per 1 GiB RAM. Not needed for MVP; revisit when we have real long-running sessions.
5. **Repo cloning** — request-specified URL (we clone pre-turn) vs LLM-controlled `clone_repo` tool? For local provider this is trivially "point `workspaceRoot` at an existing project." For E2B we need a boot-time clone step. Default to agent-controlled for flexibility.
6. **Resource limits per session** — max sandbox lifetime, max disk, max processes. Kill-switch so a runaway agent doesn't burn $$$.
7. **Existing V8 isolate code-mode (`apps/server/src/agent/lib/code-mode.ts`)** — keep for fast in-process tool batching; sandbox handles fs/shell work.
8. **Cleanup** — session-terminate handler destroys sandbox; add TTL fallback. Cost trade-off for pause-vs-destroy on E2B.
9. **New:** Tool-level path model confirmation — LLM emits workspace-relative absolute paths (`/src/foo.ts`). Tool descriptions document this explicitly. Validate the LLM follows the convention in practice; if it routinely emits host-absolute paths we may need a normalization step.
10. **New:** Dep-graph compatibility — `@mastra/core` vs our TanStack AI / `@ai-sdk/*` versions. First thing to check in the spike.

---

## 11. Constraints worth remembering (verified from docs, not user-approved policy)

These are factual notes from the source docs / SDK code, not commitments:

- **Long-running shell commands inside a VO handler block the single-writer queue and force you to keep the old deployment version live until the invocation finishes.** Documented in Restate's timer/sleep guidance — not strictly forbidden, but anti-pattern. If we adopt a sandbox at all, the long-running execution should happen inside the sandbox provider, with VO methods staying short.
- **OpenAI's pattern intentionally hides raw `write_file` from the LLM** — they expose `apply_patch` (structured diff). Worth considering, but not a rule we've adopted.
- **Read/write split for sandbox tools is fragile** — bash IS a write (`cat foo > bar`, `npm install`, etc.). If we ever want to split tool paths, "ephemeral vs durable jobs" is a cleaner axis than "reads vs writes". Still open.
- **Provider footguns to watch if we shortlist them later:** Vercel Sandbox 5h hard lifetime cap + single region (`iad1`); Modal Sandbox tier is ~3× general tier pricing; Cloudflare Sandbox GA mid-2026.

---

## 12. Sources

### OpenAI Agents SDK (the reference pattern)

- [openai/openai-agents-python — sandbox tree (main)](https://github.com/openai/openai-agents-python/tree/main/src/agents/sandbox)
- [BaseSandboxClient — sandbox_client.py](https://github.com/openai/openai-agents-python/blob/main/src/agents/sandbox/session/sandbox_client.py)
- [BaseSandboxSession — base_sandbox_session.py](https://github.com/openai/openai-agents-python/blob/main/src/agents/sandbox/session/base_sandbox_session.py)
- [SandboxSession (instrumented) — sandbox_session.py](https://github.com/openai/openai-agents-python/blob/main/src/agents/sandbox/session/sandbox_session.py)
- [Resolution logic — runtime_session_manager.py](https://github.com/openai/openai-agents-python/blob/main/src/agents/sandbox/runtime_session_manager.py)
- [Runtime glue — runtime.py](https://github.com/openai/openai-agents-python/blob/main/src/agents/sandbox/runtime.py)
- [Manifest — manifest.py](https://github.com/openai/openai-agents-python/blob/main/src/agents/sandbox/manifest.py)
- [Capability base — capabilities/capability.py](https://github.com/openai/openai-agents-python/blob/main/src/agents/sandbox/capabilities/capability.py)
- [Shell capability — capabilities/shell.py](https://github.com/openai/openai-agents-python/blob/main/src/agents/sandbox/capabilities/shell.py)
- [Filesystem capability — capabilities/filesystem.py](https://github.com/openai/openai-agents-python/blob/main/src/agents/sandbox/capabilities/filesystem.py)
- [In-tree providers — sandboxes/__init__.py](https://github.com/openai/openai-agents-python/blob/main/src/agents/sandbox/sandboxes/__init__.py)
- [Provider extensions — extensions/sandbox/](https://github.com/openai/openai-agents-python/tree/main/src/agents/extensions/sandbox)
- [pyproject.toml extras (provider distribution)](https://github.com/openai/openai-agents-python/blob/main/pyproject.toml)
- [The next evolution of the Agents SDK — OpenAI](https://openai.com/index/the-next-evolution-of-the-agents-sdk/)
- [The New Stack — OpenAI's Agents SDK separates the harness from the compute](https://thenewstack.io/openai-agents-sdk-sandboxes/)
- [TechCrunch — OpenAI updates its Agents SDK](https://techcrunch.com/2026/04/15/openai-updates-its-agents-sdk-to-help-enterprises-build-safer-more-capable-agents/)

### Sandbox-agent (Rivet) — rejected

- [rivet-dev/sandbox-agent — GitHub](https://github.com/rivet-dev/sandbox-agent)
- [Sandbox Agent docs](https://sandboxagent.dev/docs)
- [Issue #136 — abort/cancel turn endpoint missing](https://github.com/rivet-dev/sandbox-agent/issues/136)
- [Issue #173 — missing permissions handler](https://github.com/rivet-dev/sandbox-agent/issues/173)
- Local skill copies: `.claude/skills/sandbox-agent/`, `.agents/skills/sandbox-agent/references/{architecture.md,session-persistence.md,manage-sessions.md,deploy/*,sdk-overview.md,...}`

### ComputeSDK (acceptable fallback)

- [computesdk/computesdk — GitHub](https://github.com/computesdk/computesdk)
- [ComputeSDK docs](https://computesdk.com)
- [@computesdk/just-bash README](https://github.com/computesdk/computesdk/blob/main/packages/just-bash/README.md)
- Key files: `packages/computesdk/src/types/universal-sandbox.ts` (unified interface), `packages/e2b/src/index.ts:264` + `packages/daytona/src/index.ts` + `packages/modal/src/index.ts:333` (the `nohup` hack for `background: true`), `packages/just-bash/src/index.ts:66` (in-memory Map, no persistence), `packages/computesdk/src/client/resources/{terminal,terminal-command,command,run,server,signal}.ts` (the hosted-runtime process API — server-backed IDs, `retrieve`, logs — only available when the sandbox IS ComputeSDK's own hosted service, not E2B/Daytona/Docker/local)

### Other multi-provider sandbox SDKs scanned (2026-04-20) — all rejected or not-a-fit

| Candidate | URL | Verdict |
|---|---|---|
| `@openai/agents` (TS port of OpenAI Agents SDK) | <https://github.com/openai/openai-agents-js> | **Not a fit yet** — sandbox Manifest (Blaxel/CF/Daytona/E2B/Modal/Runloop/Vercel) launched Python-first in April 2026; TS support "planned for a future release." Vaporware for TS today. |
| Dagger `container-use` | <https://github.com/dagger/container-use> | **Not a fit** — Docker/Dagger-scoped MCP server for parallel coding-agent containers + git worktrees. Single runtime, not a provider abstraction. |
| Freestyle.sh | <https://www.npmjs.com/package/freestyle-sandboxes> | **Not a fit** — runs on Freestyle's own VMs only. |
| CodeSandbox SDK (`@codesandbox/sdk`) | <https://github.com/codesandbox/codesandbox-sdk> | **Not a fit** — single-provider wrapper over CodeSandbox microVMs. |
| Vercel AI SDK v6 Code Execution Tool | <https://vercel.com/blog/ai-sdk-6> | **Partial fit** — adapters for Blaxel/CF/Daytona/E2B/Modal/Runloop/Vercel, but no local provider and AI-tool-shaped (not general sandbox SDK). |
| LangChain.js / LangGraph / deepagents | <https://github.com/langchain-ai/deepagents> | **Not a fit** — sandbox backends exist but Python-primary; JS side wires one provider per tool. |
| Cloudflare Sandbox SDK + Agents SDK | <https://github.com/cloudflare/sandbox-sdk> | **Not a fit** — CF-only runtime. |
| cased/sandboxes | <https://github.com/cased/sandboxes> | **Not a fit** — truly unified (E2B/Modal/Daytona/Hopx/Vercel/Sprites/CF) but Python-only + CLI, no TS bindings, no local provider. |
| alibaba/OpenSandbox | <https://github.com/alibaba/OpenSandbox> | **Partial fit** — unified sandbox platform (its own Docker/K8s runtime) with TS SDK; NOT an abstraction over E2B/Daytona/etc. v0.1.11. |
| mattpocock/sandcastle | <https://github.com/mattpocock/sandcastle> | **Partial fit** — TS-first, Docker/Podman/Vercel/bind-mount/local-process providers, v0.4.8; agent-orchestrator framing (branch merging, iteration) more than raw sandbox SDK. |
| `@agent-infra/sandbox` | <https://www.npmjs.com/package/@agent-infra/sandbox> | **Not a fit** — ByteDance AIO Sandbox, single backend. |
| MCP sandbox gateways (E2B/Daytona MCP) | <https://github.com/e2b-dev/awesome-mcp-gateways> | **Not a fit** — run MCP tools INSIDE a sandbox; not a provider-abstracting layer. |
| CrewAI / Agno (TS) | — | **Not a fit** — no credible TS sandbox abstraction as of April 2026. |
| Inngest realtime/compute | <https://www.inngest.com/docs> | **Not a fit** — durable workflow, no sandbox/exec primitive. |

### Mastra Workspace (leading candidate — interface + dependency both in play)

- [Mastra Workspace — overview](https://mastra.ai/docs/workspace/overview)
- [Mastra Workspace — filesystem](https://mastra.ai/docs/workspace/filesystem)
- [Mastra Workspace — sandbox](https://mastra.ai/docs/workspace/sandbox)
- [Mastra Workspace — skills](https://mastra.ai/docs/workspace/skills)
- [Mastra Workspace — local sandbox reference](https://mastra.ai/reference/workspace/local-sandbox)
- [mastra-ai/mastra — GitHub](https://github.com/mastra-ai/mastra)
- [Agent Skills spec (open)](https://agentskills.io)
- **Installed in `apps/server`** (2026-04-20): `@mastra/core@1.25.0`, `@mastra/e2b@0.1.2`, `@mastra/daytona@0.2.1`. Blaxel not installed; not required.
- Server typecheck clean after install — no dep-graph collision with `@tanstack/ai` / `@ai-sdk` aliases.
- Key installed-source paths (use for implementation reference):
  - `apps/server/node_modules/@mastra/core/dist/chunk-DNLZ6XAZ.js`
    - `:2481-2566` — `ProcessHandle` base class
    - `:2569-2652` — `SandboxProcessManager` base class (incl. `_tracked`, `_dismissed`)
    - `:2656-2798` — `LocalProcessHandle` + `LocalProcessManager` (execa detached, in-memory Map)
    - `:3111-3157` — `MastraSandbox` ctor + default `executeCommand`
    - `:3508-3574` — `buildSeatbeltCommand` / `buildBwrapCommand` (note bwrap `--die-with-parent`)
    - `:3697-3739` — `LocalSandbox.stop()` / `destroy()` (not wired to SIGTERM)
  - `apps/server/node_modules/@mastra/core/dist/docs/references/reference-workspace-process-manager.md` — public contract
  - `apps/server/node_modules/@mastra/e2b/dist/index.js`
    - `:172-222` — `E2BProcessHandle` (RPC-backed kill/wait/sendStdin via sandboxId+pid)
    - `:223-284` — `E2BProcessManager` (server-authoritative `list()` + `connect()`-based reattach)
  - `apps/server/node_modules/@mastra/daytona/dist/index.js`
    - `:249-356` — `DaytonaProcessHandle` (sessionId-based, `getSessionCommand` for exit code)
    - `:357-407` — `DaytonaProcessManager` (sessionId spawn, local-only `list()` — needs shim for reattach)
  - `node_modules/.bun/e2b@2.19.0/.../e2b/dist/index.mjs`
    - `Commands.connect(pid, opts)` at `:3179-3218` — reattach RPC
    - `Commands.list()` at `:3055-3073` — server-authoritative list
    - `DEFAULT_SANDBOX_TIMEOUT_MS = 300_000` at `:379`
  - `node_modules/.bun/@daytonaio+sdk@0.143.0+.../src/Process.js:320` — `listSessions()` (not called by Mastra adapter; available via raw SDK for the durability shim)
  - `node_modules/.bun/execa@9.6.1/.../execa/lib/terminate/cleanup.js:5-8` — cleanup skipped when `detached:true` (explains why local procs may orphan instead of auto-dying)

### Provider docs

- [E2B — Sandbox persistence](https://e2b.dev/docs/sandbox/persistence)
- [E2B — JS SDK reference](https://e2b.dev/docs/sdk-reference/js-sdk/v2.2.9/sandbox)
- [E2B — Pricing](https://e2b.dev/pricing)
- [E2B — Issue #875 (autoPause + connect interaction)](https://github.com/e2b-dev/e2b/issues/875)
- [Daytona — Sandbox Management](https://www.daytona.io/docs/en/sandbox-management/)
- [Daytona — Pricing](https://www.daytona.io/pricing)
- [Sub-90ms Cloud Code Execution: Daytona case study (Medium)](https://medium.com/@kacperwlodarczyk/sub-90ms-cloud-code-execution-how-daytona-replaced-docker-in-our-ai-agent-stack-b6f343e4e547)
- [Daytona vs Modal — Northflank](https://northflank.com/blog/daytona-vs-modal)
- [Modal — Sandbox guide](https://modal.com/docs/guide/sandbox)
- [Modal — Sandbox snapshots](https://modal.com/docs/guide/sandbox-snapshots)
- [Modal — Cold start performance](https://modal.com/docs/guide/cold-start)
- [Modal — Memory snapshots](https://modal.com/docs/guide/memory-snapshots)
- [Modal — Pricing](https://modal.com/pricing)
- [Vercel Sandbox — Docs](https://vercel.com/docs/vercel-sandbox)
- [Vercel Sandbox — Pricing & limits](https://vercel.com/docs/vercel-sandbox/pricing)
- [Cloudflare Sandbox — Docs](https://developers.cloudflare.com/sandbox/)
- [Cloudflare Sandbox — Limits](https://developers.cloudflare.com/sandbox/platform/limits/)
- [Cloudflare Sandbox — Lifecycle](https://developers.cloudflare.com/sandbox/concepts/sandboxes/)
- [Cloudflare Containers — Pricing](https://developers.cloudflare.com/containers/pricing/)

### Restate

- [Restate — Journaling Results / Long-Running Operations](https://docs.restate.dev/develop/ts/journaling-results)
- [Restate — Scheduling & Timers (delayed messages)](https://docs.restate.dev/develop/java/durable-timers)
- [Restate — Workflows](https://docs.restate.dev/develop/java/workflows/)
- [Restate — Awakeables](https://docs.restate.dev/develop/go/awakeables/)
- [Restate — Server config](https://docs.restate.dev/operate/configuration/server)

---

## 13. Quick links to in-repo investigation evidence

- Existing skill copies: `.agents/skills/sandbox-agent/references/`
- Existing tool wrapping: `apps/server/src/agent/lib/build-agent-tools.ts:38-69` (`wrapTool`)
- Existing code-mode V8 isolate: `apps/server/src/agent/lib/code-mode.ts:1-9`
- Existing subagent spawn: `apps/server/src/agent/lib/system-tools.ts:14-114`
- Per-turn config entry: `apps/server/src/restate/services/agent-session.ts:177-197`
- HTTP route: `apps/server/src/routes/agent-session-stream.ts:13-43`
- Request schema: `apps/server/src/agent/lib/normalize-input.ts:20-22`
- Architecture spec: `docs/ARCHITECTURE.md`
- Session lifecycle: `docs/SESSION_LIFECYCLE_AND_STREAMING.md`
- Step durability: `docs/STEP_LEVEL_DURABLE_ARCHITECTURE.md`
