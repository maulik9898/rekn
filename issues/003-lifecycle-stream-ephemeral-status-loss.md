# Issue 003 — Session status lost when lifecycle stream TTL-evicts

**Status:** OPEN — diagnosed, not yet fixed
**Branch:** `poc/agent-orchestration`
**First observed:** 2026-04-18 via `sub_ff3970ef71b008ad`
**Severity:** UI has no way to recover "is this session running / idle / errored" for any session whose lifecycle events were emitted more than `LIFECYCLE_STREAM_TTL_SECONDS` ago and not refreshed since. Grey/unknown badges everywhere after idle periods.
**Impacted components:**
- `apps/server/src/durable-streams/lifecycle-stream.ts` (TTL constant + append helper)
- `apps/server/src/restate/services/agent-session.ts` (emit-started / emit-finished sites)
- `apps/web/src/db/lifecycle/*` (client-side read path, if present)
- Durable Streams server (in-memory `DurableStreamTestServer`)

---

## Purpose of this document

This file is the **shared memory** for the lifecycle-retention investigation across agent sessions. Every agent (Claude, Codex, subagents, future sessions) that picks this up should:

1. Read the **Evidence log** and **Attempts log** before proposing anything.
2. Append a new entry to **Attempts log** for every hypothesis tested — include what was tried, the exact diff/commands, the observed result, and whether it helped / was neutral / caused regression.
3. Update **Current hypotheses** as evidence shifts.
4. Update **Status** if the issue is resolved or narrowed.
5. Never silently delete historical entries.

Keep entries concrete: file:line references, actual commands, actual output numbers.

---

## Problem statement

The lifecycle stream at `/lifecycle/<actorId>` is the only channel the client uses to learn whether a given AgentSession / subagent is `running`, `idle`, or `error`. It is a **delta/event stream** — each `running` / `idle` event is written at turn start / turn finish.

The stream has a TTL of **3600 seconds** (`LIFECYCLE_STREAM_TTL_SECONDS` at `apps/server/src/durable-streams/lifecycle-stream.ts:6`). Every append extends the TTL. When nothing writes for an hour, the in-memory durable-streams server **evicts the entire stream** (not just old data — the stream record). The next `ensureLifecycleStream(actorId)` call recreates it empty.

Net result: a user who runs a session, closes the tab, and comes back 2 hours later sees **no lifecycle events at all** for that session (or any older sessions from the same actor). The UI has nothing to render an "idle ✅" badge against, so it displays nothing / grey.

This is a **retention** problem, not a correctness problem — the VO state is fine, the work actually completed. The observability channel is just ephemeral by design.

---

## Environment

- Durable Streams: `DurableStreamTestServer` (in-memory, started by `apps/server/src/durable-streams/local-server.ts`)
- Listener: `localhost:4437` (configurable via `DURABLE_STREAMS_PORT` env, default `4437`)
- Storage backend: `apps/server/data/streams/streams/<base64(path)>~<instance-id>~<checksum>/segment_00000.log`
- TTL constant: 3600s (1 hour)
- Actor binding: lifecycle stream path is per-user (`lifecycle/<actorId>`); every session owned by that actor (including subagents, which inherit actorId from parent) writes into the same stream.

---

## Reproduction

1. Start the dev stack with an empty `apps/server/data/` (or just a cold cache for the target actor).
2. Send a message through the browser so a session is created. Note the session id and the actorId from the devtools Network tab (`actorId` field on the outgoing message).
3. Spawn subagents so you have ~N children running for ~M seconds.
4. Wait out the TTL — **leave the tab idle for >60 minutes** with no messages sent (no writes to extend TTL).
5. Come back and open the app. In the browser devtools Network panel, inspect the SSE connection to `/api/lifecycle/stream?actorId=<id>`.

**Expected (what a user wants):** the sidebar shows badges like `idle`, `running`, etc., derived from historical + live events.
**Observed:** the SSE stream delivers nothing (or only events from whatever fires *after* reconnection). The on-disk `segment_00000.log` for `/lifecycle/<actorId>` is **0 bytes**.

---

## Evidence log (append-only, newest at bottom)

### 2026-04-18 — `sub_ff3970ef71b008ad` + `user-185a0984` — first direct observation

User asked: "sub_ff3970ef71b008ad has some subagents called, check the status of these in the lifecycle durable stream."

**State verified via Restate admin (`POST http://localhost:9070/query`):**

```
service_name = AgentSession
service_key  = sub_ff3970ef71b008ad
state.actorId = "user-185a0984"
```

So all lifecycle events for this subagent and its 10 children should have landed in `/lifecycle/user-185a0984`.

**File system evidence:**

| Path | Created | Log size |
|---|---|---|
| `/sessions/sub_ff3970ef71b008ad` | 2026-04-18 15:14:21 | 820 KB |
| `/sessions/sub_7f0991b8023e83b2` (1 of 10 children) | 2026-04-18 15:14:29 | 259 KB |
| `/lifecycle/user-185a0984` | **2026-04-18 18:45:49** | **0 bytes** |

The subagents ran at 15:14. The lifecycle stream dir was freshly created 3.5 hours later — past the 1h TTL — with an empty segment.

**Live durable-streams read confirms empty:**

```
curl -s http://localhost:4437/lifecycle/user-185a0984?live=false
[]
```

Response headers: `Stream-Next-Offset: 0000000000000000_0000000000000000`, `etag: ":-1:..."` (offset -1 = never written since creation).

**Other lifecycle streams on disk for cross-reference:**

| Path | Created | Size |
|---|---|---|
| `/lifecycle/user-d3a81bdf` | 2026-04-18 00:27 | 9.2 KB (40 events — working stream used in earlier tests) |
| `/lifecycle/user-e698b292` | 2026-04-18 07:53 | 0 bytes (also TTL-evicted) |
| `/lifecycle/repro-test` | 2026-04-18 11:52 | 6.1 KB |

Same pattern across users: any stream older than the last activity window for that actor is empty.

**Cross-check — children actually completed:**
- `sub_7f0991b8023e83b2` VO state: `turnActive=false`, full assistant message with summary of 20 unitConvert calls.
- Sampled `sub_7f098bb8023e7980`, `sub_7f098fb8023e804c`, `sub_7f099ab8023e92fd` via `/AgentSession/<id>/getHistory` → all end with assistant messages (no dangling user or tool role), confirming each turn closed cleanly.

So: work finished, state is durable in Restate VO, but the lifecycle event log is gone.

---

## Attempts log (append-only, newest at bottom)

*No fix attempts yet — this entry exists as a template. Every future attempt MUST append here with: date, what was tried, exact diff/commands, observed result, regression check.*

### Template for future attempts

```
### YYYY-MM-DD — <short title>

**Hypothesis:** <what you thought>
**Change:** <file:line references + diff or command>
**Result:**
  - Reproduction after change: bug reproduces? yes/no, details
  - Performance impact: <write-volume, memory, etc.>
  - Other sessions still work: yes | no — <details>
**Verdict:** helped | neutral | regression
**Notes:** <anything surprising>
```

---

## Current hypotheses (ranked)

1. **(Primary)** The lifecycle stream is the wrong data model for "what is the current status of session X?". It answers "what transitions happened recently?" — which is only partially useful, and only while the stream exists. Cold reads need a snapshot source, not an event replay.
2. **(Secondary)** The 1h TTL was chosen for the original POC assumption of "always-open browser"; real users close tabs.
3. **(Tertiary)** Even if TTL were infinite, the in-memory server's process lifetime caps retention at "since last `bun run dev`". Any server restart wipes state.

---

## Proposed fixes

### Fix A — Status snapshot on subscribe (recommended, architecturally right)

Split "current state" from "transitions":
- Add a shared handler `AgentSession#getStatus() → { status, epoch, startedAt, lastStatus }` that reads from existing VO state (`turnActive`, `activeTurnEpoch`, `turnStartedAt`). No new state needed.
- On `GET /api/lifecycle/stream?actorId=X`, **before piping the SSE tail**, query a Restate index of sessions owned by actorId and emit a synthetic initial snapshot event per session (same `lifecycleSchema.sessions.upsert` shape). Then start the live tail as today.
- Client needs no change — the existing State Protocol materializer consumes the snapshot like any other event.

Pros: cold reads always work, no TTL tuning, no data loss on restart. Clean separation of responsibilities.
Cons: needs a secondary index "sessions by actorId" on the server. Restate doesn't natively index VO state by foreign key — we'd store this in a separate Service (e.g., an `ActorSessionIndex` keyed by actorId containing a list of sessionIds, updated on first-message of each session).

### Fix B — Longer TTL + retention guarantee

Bump `LIFECYCLE_STREAM_TTL_SECONDS` to 86400 (24h) or higher. Every append extends it, so active users effectively never lose their stream. Leaves the gap for truly-idle users / server restarts, but covers 99% of POC use cases.

Pros: one-line change.
Cons: doesn't survive server restart; doesn't help if someone comes back after 48h; wastes memory retaining old transition events that nobody will read.

### Fix C — Replay from VO state on empty stream

Keep the event-stream model. When the SSE route sees the stream is empty (size 0 on first read), fall back to enumerating `actorId`'s sessions and re-emitting their current state as events into the stream (so subsequent reads see them too).

Pros: no client changes; heals stale streams lazily.
Cons: needs the same actorId→sessions index as Fix A, AND adds a write-heavy first-request path. Adds a race condition if two browsers subscribe simultaneously.

### Fix D — Do not rely on lifecycle stream for status at all

Query `AgentSession#getStatus` directly from the client for each session in the sidebar, using React Query with a reasonable `staleTime`. Keep the lifecycle stream purely for push-notification of changes (and ignore gaps — the query will catch up on refocus).

Pros: simplest mental model; events = deltas, queries = state.
Cons: N queries per sidebar render (mitigable with a batch `getStatusByActor(actorId)` handler).

**Recommendation:** Fix D for the POC (single `getStatusByActor` handler, ~30 lines, client batches into a single request on mount and on window focus). Graduate to Fix A post-POC when we add an actor→sessions index for other reasons (auth, multi-user, etc.). Explicitly reject Fix B — it's a number-bump that doesn't address the model mismatch and will re-break every time the server restarts.

---

## Files to inspect / touch when resolving

| Path | Role |
|---|---|
| `apps/server/src/durable-streams/lifecycle-stream.ts` | TTL constant at line 6; append helper |
| `apps/server/src/restate/services/agent-session.ts` | Emit sites at ~`:119-141` (`emit-started`) and `:196-221` (`emit-finished`); VO state fields to reuse |
| `apps/server/src/routes/lifecycle-stream.ts` | SSE proxy route — where snapshot-on-subscribe would live (Fix A / C) |
| `apps/server/src/routers/index.ts` | oRPC handler location for `getStatus` / `getStatusByActor` (Fix D) |
| `apps/web/src/db/lifecycle/client.ts`, `provider.tsx`, `use-lifecycle-db.ts` | Client read path; unchanged for Fix A/C, replaced/augmented for Fix D |
| `apps/server/src/durable-streams/local-server.ts` | Where `DurableStreamTestServer` is started; TTL behavior lives in that package |
| `packages/contracts/src/schemas/lifecycle.ts` | `SessionStatusSchema` — already defines the row shape we need |

---

## Related

- `issues/002-duplicate-tool-calls-parser-bug.md` — different issue, same data-path (session streams have their own TTL concern, noted below).
- `docs/SESSION_LIFECYCLE_AND_STREAMING.md` — original design doc for lifecycle; doesn't address retention.
- Session streams at `/sessions/<sessionId>` are ALSO subject to TTL eviction, but they're less visible because the page reloads full K/V from `AgentSession#getHistory` on mount and treats the stream as live-deltas-only. Lifecycle has no equivalent "getHistory" today — that's the gap.
