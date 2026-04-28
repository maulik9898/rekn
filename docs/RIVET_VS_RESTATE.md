# Rivet vs Restate — Research & Migration Notes

> **Status:** RESEARCH IN PROGRESS — nothing decided. No migration approved.
> **Date:** 2026-04-19
> **Author context:** Notes from comparing Rivet Actors (rivetkit 2.2.0) against our current Restate VO setup, after reading the rivetkit / rivetkit-client-javascript / multiplayer-game skills and Rivet's self-hosting + http-server + workflows + sandbox docs. Recommendations below are the assistant's opinions only — not user-approved decisions.

---

## 1. Why we're looking at Rivet

Two concrete pressures on the current Restate setup:

1. **Sandbox environment + background jobs** (see `SANDBOX_AND_BACKGROUND_JOBS.md`) — we need a way to run long-lived shell processes per agent session. Restate VO handlers aren't a great fit for long-running shells (single-writer queue + 1-min default inactivity timeout).
2. **Explicit queue/lifecycle model** — Restate gives us implicit queuing via exclusive VO handlers. Rivet exposes queues as a first-class primitive, which may fit Rekn's future control lanes better: prompt input, cancel/stop, subagent replies, sandbox process events, and HITL approvals.

Rivet Actors + Workflows offer comparable durable-execution semantics to Restate **plus** first-class actor queues, background `run` lifecycle, realtime events, and a pre-built sandbox primitive. Worth investigating whether consolidating the actor/orchestration layer onto Rivet is a net win. Durable Streams remains a separate decision; it is not automatically replaced by Rivet events.

---

## 2. Architectural overlap (verified against docs)

Both Rivet and Restate are virtual-actor / single-writer-per-key with durable state, version-aware deployment, and scale-to-zero. The technical playing field is much closer than the surface comparison suggests.

| Capability | Restate (today) | Rivet (Actor + Workflow) |
|---|---|---|
| Journal-based replay | ✅ `ctx.run` | ✅ `ctx.step` |
| Durable sleeps | ✅ `ctx.sleep` | ✅ `loopCtx.sleep / sleepUntil` |
| Awakeables / external completion | ✅ awakeables | ✅ `queue.next({ completable: true })` + `message.complete(...)` |
| Step retries with backoff | ✅ | ✅ `maxRetries / retryBackoffBase / retryBackoffMax` |
| Parallel composition | ✅ `RestatePromise.all/allSettled` | ✅ `loopCtx.join` |
| First-winner | partial | ✅ `ctx.race` |
| Try/catch step (failure as data) | manual | ✅ `tryStep` |
| Saga / compensating rollback | manual | ✅ `rollbackCheckpoint` + per-step `rollback` |
| Single-writer per key | ✅ | ✅ |
| Live events | Durable Streams side channel | ✅ actor events over WebSockets; useful for live status/presence |
| Durable client stream log | ✅ `@durable-streams/client` with offsets + producer idempotency | ⚠️ no direct replacement from `c.broadcast`; keep Durable Streams unless a separate durable event-log design replaces it |
| Per-key persistence | K/V state | `c.state` (CBOR) + `c.kv` + `c.db` (SQLite per actor, 10 GiB cap) |
| Sandbox primitive | none (planning `SandboxJobs` VO) | `rivetkit/sandbox/{local,docker,e2b,daytona,vercel,modal,computesdk}` pre-wired |

Citations: [Rivet architecture](https://rivet.dev/docs/general/architecture), [runtime modes](https://rivet.dev/docs/general/runtime-modes), [lifecycle](https://rivet.dev/docs/actors/lifecycle), [actions](https://rivet.dev/docs/actors/actions), [queues](https://rivet.dev/docs/actors/queues), [workflows](https://rivet.dev/docs/actors/workflows), [events](https://rivet.dev/docs/actors/events), [sandbox actors](https://rivet.dev/docs/actors/sandbox). Durable Streams remains Rekn's durable client log per `docs/ARCHITECTURE.md`.

---

## 3. Engine / driver state storage (verified from self-hosting docs)

For self-hosted Rivet Engine, the engine is a single Rust binary or container. RivetKit also supports local/default drivers for development and single-node deployments. State backends:

| Backend | Recommended use | Notes |
|---|---|---|
| **File system (RocksDB-based)** | Production-ready single-node, dev | Default. Configurable path. ([/docs/self-hosting/filesystem](https://rivet.dev/docs/self-hosting/filesystem)) |
| **PostgreSQL** | Multi-node | Marked **experimental**. Direct connections only — explicitly rejects PgBouncer/Supavisor/AWS RDS Proxy. Some managed Postgres providers (Supabase, PlanetScale) need `unstable_disable_lock_customization: true`. ([/docs/self-hosting/postgres](https://rivet.dev/docs/self-hosting/postgres)) |
| **FoundationDB** | Multi-region scale | Enterprise-only. |
| **Cloudflare Durable Objects** | Edge | Separate driver, doesn't use the engine. |

Per-actor data sits *inside* the engine store, not separately:
- `c.state` — single CBOR blob, ≤128 KiB recommended, hard 128 KiB per KV value
- `c.kv` — raw KV, **10 GiB per actor cap**
- `c.db` — SQLite (rides on KV), shares the 10 GiB cap

For a Rekn spike or small single-node deployment, the `file_system` driver is the likely default. If Rekn needs multi-node self-hosting soon, the experimental Postgres backend becomes a real migration risk.

---

## 4. Limitations + concrete solutions

Each limitation flagged during research has a documented solution path.

### 4.1 — 128 KiB `c.state` cap blocks `messages: UIMessage[]`

**Solution: store messages in `c.db` (SQLite per actor).** Source: [/docs/actors/sqlite](https://rivet.dev/docs/actors/sqlite).

```ts
const agentSession = actor({
  state: { turnEpoch: 0, turnActive: false, lastStatus: "ok", actorId: "" },  // small fenced fields only
  db: db({
    onMigrate: async (db) => {
      await db.execute(`CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        turn_epoch INTEGER NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL
      )`);
      await db.execute(`CREATE INDEX IF NOT EXISTS idx_messages_epoch ON messages (turn_epoch)`);
    },
  }),
  // ...
});
```

Bonus over current Restate setup: messages become **queryable** (`SELECT * FROM messages WHERE turn_epoch = ?`) instead of unpacking a CBOR blob.

### 4.2 — Deterministic UUID/time requires explicit workflow steps

**Solution: wrap nondeterministic values in `ctx.step`.** Rivet workflows replay named steps, so generate values like UUIDs and timestamps inside a step and reuse the recorded result on replay. This is equivalent in outcome to Restate's `ctx.rand.uuidv4()` / `ctx.date.now()`, but more explicit.

```ts
const txid = await ctx.step("uuid", () => crypto.randomUUID());
const startedAt = await ctx.step("now", () => Date.now());
```

Recorded once, replayed deterministically.

Source: [Rivet workflows — durable, replayable steps](https://rivet.dev/docs/actors/workflows).

### 4.3 — `wait: true` is only dangerous in same-actor or cyclic waits

The earlier blanket warning "wait:true between actors = deadlock risk" was too broad.

**Safe shape for Rekn:** parent waits for child completion; child does not synchronously wait on parent. This matches current Restate blocking-subagent behavior.

**Also safe:** async child completion reply is fire-and-forget into the parent's queue. Parent may be busy, but the child is not blocked waiting for the parent to process the reply.

**Dangerous shapes:**
- same actor sends `wait:true` to itself from its busy run loop
- parent waits for child while child waits synchronously for parent

For blocking subagent fan-out, use the queue request/reply pattern and `loopCtx.join`:

```ts
const results = await loopCtx.join("subagents", Object.fromEntries(
  children.map((c, i) => [`child-${i}`, {
    run: async (b) => b.tryStep(`spawn-${i}`, async () => {
      return await b.client<typeof registry>()
        .agentSession.getOrCreate([c.childId])
        .send("turn", {
          content: c.task,
          sessionId: c.childId,
          actorId,
        }, {
          wait: true,
          timeout: SUBAGENT_BLOCKING_TIMEOUT,
        });
    }),
  }])
));
```

For async child completion, do **not** wait on the parent:

```ts
await parentHandle.send("subagentReply", {
  childId: ctx.key[0],
  task,
  result,
});
```

Sources: [Rivet queues — request/reply](https://rivet.dev/docs/actors/queues#request-reply-pattern), [Rivet queues — avoid same-actor/cyclic `wait:true`](https://rivet.dev/docs/actors/queues#avoid-wait-true-between-actors), [Rivet workflows — join/tryStep](https://rivet.dev/docs/actors/workflows).

### 4.4 — Streaming tokens: keep Durable Streams; use Rivet events only as live side-channel

The previous version incorrectly claimed `c.broadcast` replaces `@durable-streams/client` and lets us drop `lifecycle-stream.ts` / `session-stream.ts`.

That is **not** a safe conclusion for Rekn. Rivet events are useful for live connected clients, but Rekn's stream layer is a durable log with:

- offset-based replay
- multi-subscriber SSE
- producer epoch fencing
- producer sequence idempotency
- reconnect from historical stream position

Those properties are part of `docs/ARCHITECTURE.md` and the current `IdempotentProducer` integration. Rivet `broadcast` can complement this for live status/presence, but should not replace Durable Streams unless we design a new durable stream/log layer.

Correct shape:

```ts
const agentSession = actor({
  events: {
    liveStatus: event<SessionStatus>(),
  },
  run: workflow(async (ctx) => {
    await ctx.loop("turn-loop", async (loopCtx) => {
      // Durable, replayable client log stays in Durable Streams.
      await loopCtx.step("append-lifecycle-started", () =>
        appendLifecycleEvent({ actorId, event: startedEvent }),
      );

      // Optional live side-channel for connected Rivet clients.
      loopCtx.broadcast("liveStatus", statusSnapshot);
    });
  }),
});
```

Client-side Rivet event subscription is still useful:

```ts
const conn = client.agentSession.getOrCreate([sessionId]).connect();
conn.on("liveStatus", (s) => updateStatus(s));
```

Sources: [Rivet events](https://rivet.dev/docs/actors/events), [Rivet lifecycle/run](https://rivet.dev/docs/actors/lifecycle), `docs/ARCHITECTURE.md` "Durable Stream protocol details" and "Producer idempotency".

### 4.5 — Multi-node Postgres backend is experimental

**Solution paths, ordered by viability for Rekn:**
1. **Single-node `file_system` driver** — explicitly "production-ready single-node." Sufficient for current scale if we accept single-node durability.
2. **Rivet Cloud** — managed; their problem to solve the multi-node backend.
3. **FoundationDB** — enterprise tier, contact sales.
4. **Stick with experimental Postgres** — possible but unsupported edges.

Default for Rekn: option 1 for a spike. Do **not** assume production has "no engine process needed" until the exact Rivet driver/topology is chosen. RivetKit can embed a runner via `registry.handler()` / `registry.serve()`, while Rivet Cloud/self-hosted deployments route through Rivet Engine depending on endpoint/driver configuration.

Sources: [Rivet self-hosting filesystem](https://rivet.dev/docs/self-hosting/filesystem), [Rivet runtime modes](https://rivet.dev/docs/general/runtime-modes), [Rivet HTTP server integration](https://rivet.dev/docs/general/http-server), [Rivet architecture/drivers](https://rivet.dev/docs/general/architecture).

### 4.6 — TypeScript-only SDK

**Not a limitation for Rekn.** User confirmed: no Python/Go/etc. services planned in this stack.

### 4.7 — Workflow replay maturity at scale

**Not solvable from docs alone.** Only verifiable by spike (port one handler, exercise replay under simulated rolling upgrade).

### 4.8 — 10 GiB per actor cap (KV + SQLite combined)

**Not relevant today.** A typical agent session ≪ 10 GiB. Worth re-checking only if we ever store full audio/video transcripts per session.

---

## 5. Fastify embedding — Rivet stays internal, just like Restate today

User requirement: **Rivet must not be exposed directly to the web.** All client traffic goes through our existing Fastify entry point.

`registry.handler` is a standard fetch-style handler (`(Request) => Promise<Response>`) — same shape we already use for oRPC. It mounts inside the existing `serverFactory` in `apps/server/src/index.ts:77-101`.

Sketch (illustrative — not yet implemented):

```ts
import { setup } from "rivetkit";
import { createServerAdapter } from "@whatwg-node/server";
import { agentSession } from "./rivet/agent-session";

const registry = setup({ use: { agentSession } });
const rivetNodeAdapter = createServerAdapter((req: Request) => registry.handler(req));

// Inside the existing serverFactory's createServer callback:
const server = createServer(async (req, res) => {
  const { matched: rpcMatched } = await rpcHandler.handle(req, res, { context: createContext(req.headers), prefix: "/rpc" });
  if (rpcMatched) return;

  const { matched: apiMatched } = await apiHandler.handle(req, res, { context: createContext(req.headers), prefix: "/api" });
  if (apiMatched) return;

  // NEW: route /api/rivet/* through RivetKit (mounted as a fetch handler)
  if (req.url?.startsWith("/api/rivet/")) {
    return rivetNodeAdapter(req, res);
  }

  fastifyHandler(req, res);
});
```

### What's web-exposed where

| Layer | Where it runs | Web-exposed? |
|---|---|---|
| Web client | browser | Hits `https://api.rekn.app/api/rivet/*` via Fastify only |
| Fastify | our existing process | Yes (existing surface, existing CORS/auth/logging) |
| Rivet runner / `registry.handler()` | **inside same Fastify process** | No — only reachable via Fastify mount |
| Rivet engine / driver | Depends on chosen topology: local/file-system driver, Rivet Cloud endpoint, or self-hosted engine | Should not be exposed to browsers |
| Actor state | file-system/RocksDB, Cloud, self-hosted engine backend, or another configured driver | not directly web-exposed |

Fastify embedding is straightforward, but the exact production topology is still a spike output. Do not assume a single-process production deployment until the driver/endpoint choice is verified.

---

## 6. Code mapping — `agent-session.ts` to Rivet

Direct file-by-file translation of `apps/server/src/restate/services/agent-session.ts`:

| Restate (today) | Rivet equivalent |
|---|---|
| `restate.object({ name, handlers: { message: exclusive(...) } })` | `actor({ state, queues: { message: queue<MessageInput, MessageResult>() }, run: workflow(...) })` |
| `ctx.set/get("messages")` | `c.db.execute("INSERT INTO messages ...")` |
| `ctx.set/get("turnEpoch" | "turnActive" | "turnStartedAt" | "lastStatus" | "actorId")` | `c.state.turnEpoch` etc (small fenced fields) |
| `ctx.run("ensure-stream", () => ensureSessionStream(ctx.key))` | `loopCtx.step("ensure-stream", () => ensureSessionStream(sessionId))` — keep Durable Streams |
| `inactivityTimeout: HANDLER_INACTIVITY_TIMEOUT` | No direct equivalent; use step timeouts, `AbortSignal`, and/or a whole-turn race |
| `ctx.rand.uuidv4()` | `await ctx.step("uuid", () => crypto.randomUUID())` |
| `appendLifecycleEvent(...)` via `ctx.run` + `@durable-streams` | `loopCtx.step("append-lifecycle", () => appendLifecycleEvent(...))`; optionally also `loopCtx.broadcast(...)` for live Rivet clients |
| `ctx.objectClient(agentSession, childId).message(...)` (blocking subagent) | `c.client<typeof registry>().agentSession.getOrCreate([childId]).send("turn", body, { wait: true })` inside a `loopCtx.join` branch |
| `RestatePromise.allSettled(childCalls).orTimeout(...)` | `loopCtx.join("subagents", { ... })` with `tryStep` per branch |
| `ctx.objectSendClient(agentSession, parentId).message(...)` (fire-and-forget reply) | `client.agentSession.getOrCreate([parentId]).send("subagentReply", body)` (no `wait`) — same fire-and-forget durable enqueue |

`endpoint.ts` (Restate service registration) becomes the `setup({ use: { agentSession } })` call. `restate/server.ts` (the separate Restate handler port) goes away.

---

## 6.5 Scenario coverage matrix — every behaviour `agent-session.ts` relies on today

Every scenario currently in `apps/server/src/restate/services/agent-session.ts` and `apps/server/src/agent/lib/system-tools.ts` mapped to a Rivet equivalent. Non-1:1 gaps and spike targets are noted below.

| Rekn scenario today (file:line in current code) | Rivet equivalent | Source |
|---|---|---|
| `restate.handlers.object.exclusive` — single-writer turn handler (`agent-session.ts:105`) | `actor.run` workflow + `queues.turn` consumed via `loopCtx.queue.next(...)` (see §6.6) | [/docs/actors/workflows](https://rivet.dev/docs/actors/workflows), [/docs/actors/queues](https://rivet.dev/docs/actors/queues) |
| `inactivityTimeout` / `abortTimeout` (handler-level, `agent-session.ts:107-108`) | **No direct equivalent.** Per-step `ctx.step(name, fn, { timeout })`. Whole-turn cap via `ctx.race({ work, timer: () => loopCtx.sleep(deadline) })` | [/docs/actors/workflows](https://rivet.dev/docs/actors/workflows) |
| `ctx.get("messages")` — UIMessage[] grows unbounded (`agent-session.ts:121`) | `c.db` (SQLite per actor) — keep out of `c.state` (128 KiB cap) | [/docs/actors/sqlite](https://rivet.dev/docs/actors/sqlite) |
| `ctx.get("turnEpoch")`, `turnActive`, `lastStatus`, `actorId`, `*Ensured` (`agent-session.ts:122-125`) | `c.state` (CBOR, fixed-shape small fields) | [/docs/actors/state](https://rivet.dev/docs/actors/state) |
| `Promise.all([ctx.get(...), ...])` parallel reads (`agent-session.ts:120-126`) | Plain field access on `c.state` — already in memory, no journal entries | [/docs/actors/state](https://rivet.dev/docs/actors/state) |
| Epoch fencing — increment `turnEpoch` BEFORE stream (`agent-session.ts:128-132`) | Same: `loopCtx.state.turnEpoch++` before any `step` | [/docs/actors/workflows](https://rivet.dev/docs/actors/workflows) |
| Sticky `actorId` first-write-wins (`agent-session.ts:136-139`) | Same pattern in `c.state` | — |
| `ctx.run("ensure-stream", …)` (`agent-session.ts:142, 151`) | `loopCtx.step("ensure-stream", …)` 1:1 | [/docs/actors/workflows](https://rivet.dev/docs/actors/workflows) |
| `ctx.date.now()` (`agent-session.ts:146`) | `await loopCtx.step("now", async () => Date.now())` | [/docs/actors/workflows](https://rivet.dev/docs/actors/workflows) |
| `ctx.rand.uuidv4()` (`agent-session.ts:157, 231`) | `await loopCtx.step("uuid", async () => crypto.randomUUID())` | [/docs/actors/workflows](https://rivet.dev/docs/actors/workflows) |
| `ctx.run("emit-started" / "emit-finished", …)` (`agent-session.ts:158-173, 238-252`) | `loopCtx.step(…)` 1:1 | [/docs/actors/workflows](https://rivet.dev/docs/actors/workflows) |
| In-handler streaming — `appendDurableStream` calls during the turn (`tanstack-durable-chat.ts`, `agent-loop.ts:113`) | Keep Durable Streams appends inside workflow steps or a replay-safe publisher. `broadcast` is optional live side-channel only, not a replacement for offset replay / idempotency. | [Rivet events](https://rivet.dev/docs/actors/events), `docs/ARCHITECTURE.md` |
| `ctx.run("pin-final-messages", async () => finalMessages)` (`agent-session.ts:201-204`) | `loopCtx.step("pin-final-messages", async () => finalMessages)` 1:1 | [/docs/actors/workflows](https://rivet.dev/docs/actors/workflows) |
| `ctx.objectSendClient(...).message(...)` — fire-and-forget reply to parent (`agent-session.ts:210-220`, `system-tools.ts:96`) | `await parentHandle.send("subagentReply", body)` with no `wait`; parent processes it when its queue loop reaches it. This is not a deadlock because the child is not waiting on the parent. | [Rivet actor communication](https://rivet.dev/docs/actors/communicating-between-actors), [Rivet queues](https://rivet.dev/docs/actors/queues) |
| `ctx.objectClient(...).message(...)` — blocking call to child (`system-tools.ts:54`) | Inside `loopCtx.join`: each branch sends to the child's `turn` queue with `{ wait: true, timeout }` and awaits the completable response. Safe if the child does not synchronously wait back on the parent. | [Rivet actor communication](https://rivet.dev/docs/actors/communicating-between-actors), [Rivet queues](https://rivet.dev/docs/actors/queues) |
| `RestatePromise.allSettled(childCalls)` (`system-tools.ts:62`) | `loopCtx.join("subagents", { childN: { run: b => b.tryStep(...) } })` — `tryStep` returns `{ ok, failure }` so one failure doesn't abort siblings | [/docs/actors/workflows](https://rivet.dev/docs/actors/workflows) |
| `.orTimeout(SUBAGENT_BLOCKING_TIMEOUT)` (`system-tools.ts:63`) | `loopCtx.race("with-timeout", { work: () => loopCtx.join(...), timer: () => loopCtx.sleep(ms) })` | [/docs/actors/workflows](https://rivet.dev/docs/actors/workflows) |
| `try { … } finally { emit-finished }` (`agent-session.ts:176-253`) | Same JS try/finally inside the loop iteration | — |
| `restate.TerminalError(409)` cancel-vs-error classification (`agent-session.ts:67-73`) | **No built-in equivalent.** Use a custom `CancelledError` class; classify in workflow `onError` hook or in catch | [/docs/actors/workflows](https://rivet.dev/docs/actors/workflows) |
| `restate.handlers.object.shared` — `getHistory`, `getStatus` runnable WHILE a turn is in flight (`agent-session.ts:257-277`) | Normal Rivet read actions plus/or live `statusChange` events. Rivet docs say actions run in parallel by default and `run` is a background lifecycle hook, so this is not inherently blocked by the workflow loop. Reads must still avoid racing on inconsistent mutable state; prefer reading persisted messages from `c.db` and small status fields from `c.state`. | [Rivet lifecycle](https://rivet.dev/docs/actors/lifecycle), [Rivet actions](https://rivet.dev/docs/actors/actions), [Rivet events](https://rivet.dev/docs/actors/events) |

**Remaining real gaps / spike targets:**
1. Handler-level inactivity/abort timeout → per-step timeouts + `ctx.race(work, sleep(deadline))`.
2. Restate cancellation classification (`TerminalError(409)`) → custom error/status convention.
3. Replay safety of Rekn's actual TanStack loop + Durable Streams publisher under crash/restart.

Everything else maps 1:1 or cleaner, and Rivet's queue model is more explicit than Restate's implicit exclusive-handler backlog.

---

## 6.6 Queue + Workflow combined shape — what replaces `restate.handlers.object.exclusive`

Today the **whole turn is one handler invocation** — `message(input) { … }` runs to completion and returns. In Rivet, the safer shape is to make mutation explicit with queues: external callers enqueue `turn`, the background workflow consumes one queued turn at a time, and read actions remain separate.

```ts
const agentSession = actor({
  state: {
    turnEpoch: 0, turnActive: false, turnStartedAt: 0,
    lastStatus: "ok", actorId: "",
    streamEnsured: false, lifecycleStreamEnsured: false,
  },
  db: db({
    onMigrate: async (db) => {
      await db.execute(`CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        turn_epoch INTEGER NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL
      )`);
    },
  }),
  queues: {
    turn: queue<MessageInput, MessageResult>(),
    subagentReply: queue<SubagentReply>(),
    control: queue<{ type: "cancel"; reason?: string }>(),
  },
  events: {
    statusChange: event<SessionStatus>(),
  },
  actions: {
    // Compatibility action for HTTP/oRPC callers that only need accepted=true.
    // Blocking callers should publish to the queue with { wait: true } instead.
    enqueueMessage: async (c, input: MessageInput) => {
      await c.queue.send("turn", input);
      return { accepted: true as const, sessionId: input.sessionId };
    },
    getHistory: async (c) => readMessages(c.db),
    getStatus:  async (c) => deriveStatusSnapshot(c.key, c.state),
  },
  run: workflow(async (ctx) => {
    await ctx.loop("turn-loop", async (loopCtx) => {
      const message = await loopCtx.queue.next("wait-turn-or-reply", {
        names: ["turn", "subagentReply"],
        completable: true,
      });

      if (message.name === "subagentReply") {
        await loopCtx.step("record-subagent-reply", () =>
          appendSubagentReply(loopCtx.db, message.body),
        );
        await message.complete?.();
        return;
      }

      const turnEpoch = ++loopCtx.state.turnEpoch;          // fence first
      loopCtx.state.turnActive = true;

      try {
        await loopCtx.step("ensure-stream", () => ensureSessionStream(loopCtx.key[0]));
        await loopCtx.step("emit-started", () =>
          appendLifecycleEvent({ actorId, event: startedEvent }),
        );
        loopCtx.broadcast("statusChange", deriveStatusSnapshot(loopCtx.key, loopCtx.state));

        const { finalMessages, lastAssistant } =
          await createAgentLoop({ ctx: loopCtx, input: message.body, /* … */ });

        await loopCtx.step("save-messages", () => saveMessages(loopCtx.db, finalMessages));
        await message.complete?.({ accepted: true, finalMessage: lastAssistant });
      } catch (err) {
        loopCtx.state.lastStatus = classifyError(err);
        await message.complete?.({ accepted: false });
        throw err;
      } finally {
        loopCtx.state.turnActive = false;
        await loopCtx.step("emit-finished", () =>
          appendLifecycleEvent({ actorId, event: finishedEvent }),
        );
        loopCtx.broadcast("statusChange", deriveStatusSnapshot(loopCtx.key, loopCtx.state));
      }
    });
  }),
});
```

What this gives us, mapped to today's behaviour:

- **Single-writer mutation.** The workflow loop processes one mutating queue message at a time. This gives the same practical turn serialization as `object.exclusive`, but the lanes are explicit.
- **Crash recovery mid-turn.** Workflow journal replays from the last `loopCtx.step`. A completable queue message is not acknowledged until `message.complete(...)`, so a crash before completion is retryable.
- **Request/response.** External callers that need a blocking result publish to the `turn` queue with `{ wait: true, timeout }`; the workflow completes that queue message. A thin compatibility action can enqueue and return `accepted=true` for fire-and-forget API routes.
- **Subagent fan-out.** Parent workflow does `loopCtx.join` over children; each branch sends to the child's `turn` queue with `{ wait: true, timeout }`. This is safe as long as the child does not synchronously wait back on the parent. `tryStep` per branch gives all-settled semantics; outer `race` gives timeout behavior.
- **Subagent reply to parent.** Async child completion sends a `subagentReply` queue message to the parent with no wait. Parent may be busy; the reply simply waits in the queue. This matches the current Restate fire-and-forget callback and is not a deadlock.
- **Streaming during the turn.** Keep Durable Streams for the durable client log. Rivet `broadcast` may mirror status or presence to connected Rivet clients, but it should not replace `IdempotentProducer` without a separate durable replay design.
- **Status reads while a turn runs.** `run` is a background lifecycle hook and actions run in parallel by default, so read actions are possible. They must read stable persisted state (`c.state` / `c.db`) and avoid mutating the same data path as the turn loop.

The honest take: queue + workflow is a different mental model, but the explicit mailbox is a real Rivet advantage for Rekn. It does **not** remove Durable Streams by itself.

Sources for §6.5 and §6.6: [Rivet workflows](https://rivet.dev/docs/actors/workflows), [Rivet queues](https://rivet.dev/docs/actors/queues), [Rivet lifecycle](https://rivet.dev/docs/actors/lifecycle), [Rivet actions](https://rivet.dev/docs/actors/actions), [Rivet events](https://rivet.dev/docs/actors/events), [Rivet actor communication](https://rivet.dev/docs/actors/communicating-between-actors), [Rivet state](https://rivet.dev/docs/actors/state), [Rivet SQLite](https://rivet.dev/docs/actors/sqlite). Restate side: [Restate workflows](https://docs.restate.dev/use-cases/workflows).

---

## 7. Incremental migration — yes, possible

The two systems can run side-by-side. We don't have to flip everything at once.

### 7.1 Why side-by-side works

1. **Independent state stores.** Restate owns its journal in its own Postgres tables; Rivet owns its state in `file_system` (RocksDB) or a separate Postgres database. No collision.
2. **Both mount as fetch handlers.** Fastify is already the routing surface — adding `/api/rivet/*` next to the existing Restate mount is mechanical.
3. **Per-session routing decision.** A new column `engine: "restate" | "rivet"` on `agent_sessions` (or just an env-flag-controlled flip) decides where new sessions land. Existing sessions stay on the engine they were created on.
4. **Subagent boundary is a clean cut.** Subagents are spawned per `toolCallId` — a parent on Restate could in principle spawn a child on Rivet, but cleaner to keep parent + children on the same engine (same column value propagates).

### 7.2 Suggested incremental order (NOT approved — illustrative)

**Phase 0 — replay spike with real agent-loop shape (1-3 days)**
- Add `rivetkit` dependency
- Define a minimal `agentSession` actor in `apps/server/src/rivet/agent-session.ts`
- Mount under `/api/rivet/*` in Fastify alongside existing Restate
- Implement a `turn` queue, workflow loop, message persistence in `c.db`, `ctx.step("llm:N")`, `ctx.step("tool:*:N")`, and Durable Streams append steps
- Include one async child reply path (`subagentReply` queue, no wait)
- Drive it from a smoke test, not the real web client
- **Goal:** validate that workflow replay actually works under Rekn's real failure-sensitive shape: TanStack chunks, Durable Streams epoch fencing, final-message pinning, cancellation/status, and child replies

**Phase 1 — sandbox layer only (low blast radius)**
- Build `SandboxJobs` as a Rivet actor (not a Restate VO) — uses `rivetkit/sandbox/{local,docker,e2b}`
- Existing `AgentSession` (Restate) calls into Rivet sandbox via HTTP / actor client
- Sandbox terminal/log live updates can use Rivet events/WebSockets, but persisted process logs should still have a durable store if the UI needs replay
- **Goal:** prove cross-engine call pattern + the sandbox primitive

**Phase 2 — new sessions on Rivet, old on Restate**
- Feature flag: new sessions get `engine: "rivet"`
- Port full `AgentSession` to Rivet workflow (messages → SQLite/KV, Durable Streams kept for client log, Rivet events optional for live status)
- Port `system-tools.ts` `createSubagent` to use `loopCtx.join`
- Old Restate sessions continue to drain naturally
- **Goal:** validate at production traffic shape with rollback option (flip flag back to `restate`)

**Phase 3 — drain Restate (only after Rivet path is proven)**
- New sessions only on Rivet
- Wait for old Restate sessions to complete or migrate them via export/import
- Remove `@restatedev/restate-sdk` dependency
- Keep or remove `@durable-streams/client` based on a separate stream-layer decision; it should not be removed merely because the actor engine changes
- Delete `apps/server/src/restate/`; only delete `durable-streams/` and stream routes if a durable replacement exists

Each phase is independently revertable.

### 7.3 What incremental migration costs

- **Two engine processes / drivers running for the migration window** — temporary operational complexity.
- **Two state stores** during migration — backups, monitoring, alerting need to cover both.
- **Cross-engine handoff is awkward at session boundaries** — best avoided by keeping each session pinned to one engine.

---

## 8. Updated verdict

**Depends on the Phase-0 replay spike** — if Rivet proves Rekn's real agent loop with Durable Streams, cancellation, and subagent replies, migrate new sessions to Rivet; otherwise stay on Restate and use Rivet only for sandbox/background jobs.

Why the verdict changed from the earlier draft:

- Rivet queues are a real advantage, not just a workaround. They make Rekn's future mailbox lanes explicit.
- The earlier deadlock concern was too broad. Fire-and-forget child replies to the parent queue are safe; only same-actor or cyclic synchronous waits are the real problem.
- Durable Streams should stay unless explicitly replaced. Rivet events are live delivery, not a drop-in durable replay/idempotency log.
- The remaining blocker is proof, not a missing primitive.

**What still needs spike-level verification before recommending:**
- Workflow replay determinism under our actual load shape (TanStack chunks, tool-call ordering, frequent lifecycle events, parallel subagent fan-out)
- Durable Streams producer epoch/sequence behavior from inside a Rivet workflow step
- Turn cancellation/error classification parity with `TerminalError(409)` semantics
- File_system / RocksDB driver behavior under crash + restart (can we trust it for prod?)
- Exact deployment topology: local/file-system driver vs Rivet Cloud vs self-hosted engine

---

## 9. Open questions

1. **Spike yes/no.** Do we run Phase 0 (1-2 days) to de-risk, or shelve this entirely and just build `SandboxJobs` as a Restate VO?
2. **If we spike, what shape?** Standalone smoke test (clean room) or behind a feature flag in dev (real traffic shape)?
3. **Engine deployment shape.** Single-process embedded (file_system driver) or do we want to run the Rust engine separately for future flexibility?
4. **Per-session routing column** — schema change to `agent_sessions`, or environment-flag-only flip?
5. **Stream layer decision.** Durable Streams should stay for now; if we ever remove it, what replaces offset replay, producer epoch fencing, and idempotent append?
6. **Sandbox layer first vs full migration first.** Phase 1 (sandbox-only Rivet, agent stays on Restate) decouples the two decisions but adds cross-engine glue that gets thrown away later.

---

## 10. Sources

### Rivet docs
- [/docs/general/architecture](https://rivet.dev/docs/general/architecture)
- [/docs/general/http-server](https://rivet.dev/docs/general/http-server)
- [/docs/general/runtime-modes](https://rivet.dev/docs/general/runtime-modes)
- [/docs/actors/design-patterns](https://rivet.dev/docs/actors/design-patterns)
- [/docs/actors/workflows](https://rivet.dev/docs/actors/workflows)
- [/docs/actors/state](https://rivet.dev/docs/actors/state)
- [/docs/actors/sqlite](https://rivet.dev/docs/actors/sqlite)
- [/docs/actors/kv](https://rivet.dev/docs/actors/kv)
- [/docs/actors/lifecycle](https://rivet.dev/docs/actors/lifecycle)
- [/docs/actors/queues](https://rivet.dev/docs/actors/queues)
- [/docs/actors/events](https://rivet.dev/docs/actors/events)
- [/docs/actors/communicating-between-actors](https://rivet.dev/docs/actors/communicating-between-actors)
- [/docs/actors/scaling](https://rivet.dev/docs/actors/scaling)
- [/docs/actors/sandbox](https://rivet.dev/docs/actors/sandbox)
- [/docs/actors/limits](https://rivet.dev/docs/actors/limits)
- [/docs/self-hosting/filesystem](https://rivet.dev/docs/self-hosting/filesystem)
- [/docs/self-hosting/postgres](https://rivet.dev/docs/self-hosting/postgres)
- [/docs/self-hosting/configuration](https://rivet.dev/docs/self-hosting/configuration)

### Restate docs
- [docs.restate.dev/use-cases/workflows](https://docs.restate.dev/use-cases/workflows)

### Durable Streams / Rekn stream design
- `docs/ARCHITECTURE.md` — "Durable Stream protocol details", "Producer idempotency", and "Crash Recovery & Durability"
- `apps/server/src/agent/lib/stream-publisher.ts` — `IdempotentProducer` usage with epoch fencing
- `apps/server/src/durable-streams/session-stream.ts` — session stream creation
- `apps/server/src/durable-streams/lifecycle-stream.ts` — lifecycle stream creation/appends

### Local skill / repo references
- `.claude/skills/rivetkit/` — main RivetKit skill (actors, workflows, state, queues, events)
- `.claude/skills/rivetkit-client-javascript/` — client SDK patterns
- `.claude/skills/multiplayer-game/` — coordinator + data-actor topology that mirrors our parent/subagent shape
- `.claude/skills/sandbox-agent/` — Rivet's sandbox primitive (relevant to `SANDBOX_AND_BACKGROUND_JOBS.md`)
- Related Rekn doc: `docs/SANDBOX_AND_BACKGROUND_JOBS.md`

---

## 11. In-repo evidence

Restate code mapped during research:
- `apps/server/src/restate/services/agent-session.ts` — full VO definition (messages, turn epoch, lifecycle stream, subagent reply)
- `apps/server/src/restate/endpoint.ts` — service registration
- `apps/server/src/agent/lib/system-tools.ts:14-114` — `createSubagent` blocking + async paths (translates to `loopCtx.join`)
- `apps/server/src/index.ts:77-101` — Fastify `serverFactory` bridging Node req/res to oRPC fetch handlers (same shape we'd use for `registry.handler`)
- `apps/server/src/routes/agent-session-stream.ts`, `routes/lifecycle-stream.ts` — Durable Streams integration that should stay unless a durable replacement is deliberately designed
