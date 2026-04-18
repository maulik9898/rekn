# Session Lifecycle & Streaming — POC Design

## Overview

This document specifies the refactor of how the browser consumes streams and displays session activity. It supersedes the multi-lane streaming approach hinted at in [`ARCHITECTURE.md`](./ARCHITECTURE.md).

**What we're building (today, POC scope):**
1. **One active content stream at a time** — collapse subagent live lanes into cards; only the focused chat streams.
2. **A per-user lifecycle stream** carrying [State Protocol](https://github.com/durable-streams/durable-streams/blob/main/packages/state/STATE-PROTOCOL.md) change events, materialized on the client via [`@durable-streams/state`](https://github.com/durable-streams/durable-streams/tree/main/packages/state) + [TanStack DB](https://tanstack.com/db).

**Out of scope for today:**
- Auth / Better Auth / `actorId → userId` migration. `actorId` remains a `localStorage` UUID for POC.
- Postgres-backed session catalog, ACL, multi-user session sharing.
- Unifying chunk types, dropping the `@tanstack/ai` transport adapter.

Companion docs:
- [`ARCHITECTURE.md`](./ARCHITECTURE.md) — overall system topology.
- [`STEP_LEVEL_DURABLE_ARCHITECTURE.md`](./STEP_LEVEL_DURABLE_ARCHITECTURE.md) — turn-loop durability.

**Status:** design agreed, not yet implemented.

---

## Context — Why We're Changing This

### 1. Client-side over-engineering

The current browser architecture (`apps/web/src/hooks/session-registry.tsx`, `use-agent-session.ts`, `subagent-preview.tsx`) supports **N live streams at once** — main chat + one per visible subagent lane. This required:

- A registry that hoists `useAgentSession` subscriptions above the UI so navigation doesn't tear them down.
- A `MAX_OPEN_SESSIONS` cap (removed in this branch) to stay under the browser's HTTP/1.1 6-connection limit.
- External-store + `useSyncExternalStore` plumbing to dedupe re-renders across consumers.
- Per-subagent `SubagentLane` components that each open their own SSE.

We don't need N live visuals — we need to know *which* sessions are running, and stream in detail only the one the user is looking at.

### 2. Reference: Vercel Open Agents

[vercel-labs/open-agents](https://github.com/vercel-labs/open-agents) runs one SSE per route. Subagents are collapsed cards; navigating into a chat opens its stream. We borrow that UX. Our **durable parallel fan-out on the server stays**; we just stop rendering every child stream live.

### 3. Current-code audit findings (addressed by this refactor)

- Three chunk-type aliases (`TanStackChunk` / `StreamChunk` / `BaseEvent`) with `any`-casts between them (`tanstack-durable-chat.ts:53-59`, `durable-stream-connection.ts:19`).
- `MESSAGES_SNAPSHOT` emitted 3× per turn defensively (`agent-loop.ts:81, 115, 123`); client reconstructs from deltas anyway.
- Magic `FLUSH_EVENT_TYPES` string set coupling publisher to library internals (`stream-publisher.ts:10-17`).
- `SessionHost` `useEffect` with no dependency array — publishes on every render, relying on shallow-equal dedup (`session-registry.tsx:137`).
- Per-subagent hosts are never unmounted; the registry grows unbounded.

Chunk-type unification + redundant snapshot removal are tracked separately (see "Not in scope" at the bottom).

---

## Design Decisions

### Decision 1 — UX: subagent cards, single active stream

- **Subagents render as collapsed cards inline in the parent chat**, not as live lanes.
- Each card shows task description + a running/idle badge + final-result summary once complete.
- Clicking a card navigates to that subagent's own chat view (`/sessions/:id`), where a single stream opens and drives that route's live view.
- The sidebar shows the list of top-level sessions with the same running/idle indicator.

**Client streaming budget:** at most two SSE connections total:
1. The current chat's content stream.
2. The user's lifecycle stream (Decision 2).

HTTP/1.1 6-connection cap becomes a non-issue; `SessionRegistry` and `MAX_OPEN_SESSIONS` can be deleted.

### Decision 2 — Status via State Protocol + TanStack DB

Status ("is this session running") is a **read model** over Virtual Object state, delivered via a per-user durable event stream whose payload follows the [State Protocol](https://github.com/durable-streams/durable-streams/blob/main/packages/state/STATE-PROTOCOL.md) — typed `insert/update/delete` events on a `session` entity. The client uses `createStreamDB` from [`@durable-streams/state`](https://github.com/durable-streams/durable-streams/tree/main/packages/state) to materialize the stream into a TanStack DB collection; components query it with `useLiveQuery`.

```
┌─────────────────────┐     ┌──────────────────────┐     ┌──────────────────┐
│  Virtual Object     │     │  Lifecycle stream     │     │  Browser         │
│  (per session)      │     │  (per actor)          │     │  TanStack DB     │
│                     │     │                       │     │  collection      │
│  turnActive: bool   │     │                       │     │                  │
│  activeTurnEpoch    │───▶│  insert/update/delete │───▶│  sessions        │
│  turnStartedAt      │     │  { type: "session" }  │     │  useLiveQuery()  │
└─────────────────────┘     └──────────────────────┘     └──────────────────┘
     source of truth            change-event log              reactive view
```

**VO state (added fields):**

```ts
type AgentSessionState = {
  // ...existing: messages, streamEnsured, turnEpoch
  turnActive: boolean         // true while message() handler is running
  activeTurnEpoch: number     // the epoch of the in-flight turn
  turnStartedAt: Date         // for stale detection in UI
}
```

- Flip `turnActive = true` at top of `AgentSession.message`; clear in `finally` (success, error, cancellation).
- Journaled — Restate replays deterministically.

**Lifecycle stream — `lifecycle:${actorId}`:**

- One durable stream per actor, TTL ~1 hour (re-extended on every write — active users never lose it).
- Payload = State Protocol change events on a `session` entity:

  ```ts
  // server side (inside ctx.run)
  await appendLifecycleEvent(actorId, lifecycleSchema.sessions.update({
    value: {
      id: sessionId,
      status: "running",          // "running" | "idle" | "error"
      epoch,
      startedAt: Date.now(),
      lastStatus: undefined,      // populated on finish
    },
    headers: { txid: crypto.randomUUID() },
  }))
  ```

- Stream replay IS the snapshot — no REST snapshot endpoint. Client reads from offset 0, materializes, stays live.

**Shared schema** (`packages/contracts/src/schemas/lifecycle.ts`):

```ts
import { createStateSchema } from "@durable-streams/state"
import { z } from "zod"

export const sessionStatusSchema = z.object({
  id: z.string(),
  status: z.enum(["running", "idle", "error"]),
  epoch: z.number(),
  startedAt: z.number(),
  lastStatus: z.enum(["ok", "error", "cancelled"]).optional(),
})

export const lifecycleSchema = createStateSchema({
  sessions: { schema: sessionStatusSchema, type: "session", primaryKey: "id" },
})
```

**Client usage:**

```ts
// apps/web/src/lib/lifecycle-db.ts
import { createStreamDB } from "@durable-streams/state"
import { lifecycleSchema } from "@rekn/contracts"

export async function createLifecycleDb(actorId: string) {
  return createStreamDB({
    streamOptions: {
      url: `/api/lifecycle/stream?actorId=${actorId}`,
      contentType: "application/json",
      sseResilience: { minConnectionDuration: 1000, maxShortConnections: 3 },
      backoffOptions: { initialDelay: 500, maxDelay: 10_000, multiplier: 2 },
    },
    state: lifecycleSchema,
  })
}
```

```tsx
// components
const running = useLiveQuery((q) =>
  q.from({ s: db.collections.sessions }).where(({ s }) => eq(s.status, "running"))
)

const card = useLiveQuery((q) =>
  q.from({ s: db.collections.sessions })
   .where(({ s }) => eq(s.id, sessionId))
   .findOne()
)
```

Differential dataflow recomputes only what changed — no `useSyncExternalStore`, no external registry, no hand-rolled snapshot+merge.

Stale detection: `q.from(sessions).where(and(eq(status,"running"), lt(startedAt, Date.now() - 10*60*1000)))` → UI marks as `"stuck"`.

### Decision 3 — Keep Durable Streams (not Restate pubsub)

Considered [`@restatedev/pubsub`](https://github.com/restatedev/pubsub). Rejected because:

- Our Durable Streams setup already handles reconnection, offsets, resilience, and SSE framing.
- `@durable-streams/state` gives us maintained client-side materialization + TanStack DB integration on that same transport.
- Adding a second streaming subsystem for one use case is more entropy than the savings justify.

Reference: [Restate streaming-responses docs](https://docs.restate.dev/ai/patterns/streaming-responses).

### Decision 4 — Two stream families, one transport

After adopting the State Protocol we have two payload shapes over the same Durable Streams transport. Keep them separate:

| Family | Per | Payload | Transport | When |
|---|---|---|---|---|
| **Content stream** | session | AG-UI chunks (text deltas, tool calls) | `apps/web/src/lib/durable-stream-connection.ts` + `@tanstack/ai` `useChat` | Rendering the focused chat. |
| **State stream** | actor | State Protocol change events | `createStreamDB` from `@durable-streams/state` | Status, aggregates, filters across sessions. |

**Rule:** append-only event log (tokens, tool deltas) → content. Last-write-wins on a keyed entity (session status) → state. Don't force tokens through insert/update.

---

## Implementation Sketch

### Current-state pointers (read these first)

| Thing | File | Notes |
|---|---|---|
| VO definition + `message()` handler | `apps/server/src/restate/services/agent-session.ts` | State interface at L34-42; handler at L46. |
| Content stream helpers | `apps/server/src/durable-streams/session-stream.ts` | **Raw `fetch`** — `@durable-streams/client` is NOT used server-side because its `fastq`/`setTimeout` internals break Restate determinism. Lifecycle writer must follow this same raw-fetch pattern. |
| Content stream proxy template | `apps/server/src/routes/agent-session-stream.ts` | SSE socket hijack pattern — `/api/lifecycle/stream` mirrors this. |
| Client actorId source | `apps/web/src/hooks/use-agent-session.ts:9-23` | `localStorage` UUID. No auth. |
| Session list source (sidebar) | `apps/web/src/hooks/use-session-history.ts` | **Client-side `localStorage` only** — no Postgres catalog. Lifecycle stream supplies the running/idle overlay on top of whatever sessions the user has visited. Subagent sessions are discoverable via the parent message tree. |
| Existing resilience wrapper | `apps/web/src/lib/durable-stream-connection.ts` | Its `sseResilience` + `backoffOptions` config feeds directly into `streamOptions` for `createStreamDB`. |

### Server changes

1. **VO state fields** — extend `AgentSessionState` and the Zod schema in `packages/contracts/src/schemas/agent-session.ts` with `turnActive`, `activeTurnEpoch`, `turnStartedAt`.

2. **`packages/contracts/src/schemas/lifecycle.ts`** — new file exporting `sessionStatusSchema` + `lifecycleSchema` (see Decision 2).

3. **`apps/server/src/durable-streams/lifecycle-stream.ts`** — new module mirroring `session-stream.ts`:

   ```ts
   export function buildLifecycleStreamPath(actorId: string) {
     return `lifecycle/${actorId}`
   }

   export async function ensureLifecycleStream(actorId: string): Promise<void> {
     // PUT with raw fetch + Stream-TTL header, treat 201 and 409 as OK
   }

   export async function appendLifecycleEvent(
     actorId: string,
     event: unknown,
   ): Promise<void> {
     // POST with raw fetch; body is `[${JSON.stringify(event)}]`
   }
   ```

4. **`AgentSession.message` handler** — wrap the existing agent loop:

   ```ts
   const turnStartedAt = new Date()
   ctx.set("turnActive", true)
   ctx.set("activeTurnEpoch", turnEpoch)
   ctx.set("turnStartedAt", turnStartedAt)

   await ctx.run("ensure-lifecycle-stream", () => ensureLifecycleStream(actorId))
   await ctx.run("emit-started", () =>
     appendLifecycleEvent(actorId, lifecycleSchema.sessions.update({
       value: { id: ctx.key, status: "running", epoch: turnEpoch, startedAt: turnStartedAt.getTime() },
       headers: { txid: ctx.rand.uuidv4() },
     })),
   )

   let lastStatus: "ok" | "error" | "cancelled" = "ok"
   try {
     // existing agent-loop code
   } catch (err) {
     lastStatus = err instanceof TerminalError && err.code === "CANCELLED" ? "cancelled" : "error"
     throw err
   } finally {
     ctx.set("turnActive", false)
     await ctx.run("emit-finished", () =>
       appendLifecycleEvent(actorId, lifecycleSchema.sessions.update({
         value: {
           id: ctx.key,
           status: lastStatus === "error" ? "error" : "idle",
           epoch: turnEpoch,
           startedAt: turnStartedAt.getTime(),
           lastStatus,
         },
         headers: { txid: ctx.rand.uuidv4() },
       })),
     )
   }
   ```

   Restate's journal handles retry idempotency across `ctx.run` boundaries.

5. **Fastify proxy** `/api/lifecycle/stream` — new route in `apps/server/src/routes/`, copy the SSE-hijack pattern from `agent-session-stream.ts`. Reads `actorId` from the query string (no auth today), `ensureLifecycleStream(actorId)`, forwards offset/live params to `${DURABLE_STREAMS_URL}/lifecycle/${actorId}`. Register in `apps/server/src/index.ts`.

### Client changes

1. **Install packages:**

   ```bash
   bun add @durable-streams/state @tanstack/db @tanstack/react-db
   ```

2. **`apps/web/src/lib/lifecycle-db.ts`** — `createLifecycleDb(actorId)` as shown in Decision 2.

3. **`apps/web/src/providers/lifecycle-provider.tsx`** — creates the `StreamDB` once the actorId is known, exposes it via context, calls `db.preload()` inside a Suspense fallback, calls `db.close()` on unmount.

4. **Mount in `apps/web/src/routes/__root.tsx`** — wrap the route outlet in `<LifecycleProvider actorId={actorId}>`. If the lifecycle stream 404s on first load (new user, no stream yet), render children with an empty collection; the first write from the server creates the stream and replay picks up.

5. **Sidebar** (`apps/web/src/components/chat-sidebar.tsx`) — keep using `useSessionHistory()` for the list; overlay running/idle via `useLiveQuery` on `db.collections.sessions.findOne(id)`.

6. **Subagent cards** (`apps/web/src/components/subagent-preview.tsx`) — replace `useRegisteredSession` with static data from the parent message tree + `useLiveQuery` for status. No per-card SSE.

7. **Delete:**
   - `apps/web/src/hooks/session-registry.tsx`
   - Per-subagent SSE subscription code inside `subagent-preview.tsx`.

8. **Keep:**
   - `apps/web/src/hooks/use-agent-session.ts` — drives the focused-chat content stream (rewritten per the switching pattern below).
   - `apps/web/src/lib/durable-stream-connection.ts` — feeds resilience config into `createStreamDB`.

### Session-switching semantics (step 2 detail)

The current hook's JSDoc tells callers to keep components mounted across session switches (`use-agent-session.ts:40-42`). That was the entire reason `SessionRegistry` existed. After this refactor the rule inverts: **each session is bound to its route mount; switching sessions means fully unmounting the old and mounting the new.**

Two changes enforce this mechanically:

1. **Key the chat component by `sessionId` at the route level:**

   ```tsx
   // apps/web/src/routes/sessions.$sessionId.tsx (or equivalent)
   export const Route = createFileRoute("/sessions/$sessionId")({
     component: () => {
       const { sessionId } = Route.useParams()
       return <SessionChat key={sessionId} sessionId={sessionId} />
     },
   })
   ```

   React treats a changed `key` as a new tree → full unmount → effect cleanups fire → abort controllers fire.

2. **Abort the stream on unmount.** Inside `useAgentSession`, replace the frozen `initialMessagesRef` with `history.data.messages` (fresh on each mount because of the key), and add an explicit `AbortController` tied to `[sessionId]` deps:

   ```tsx
   const initialMessages = history.data.messages // no useRef

   const connection = useMemo(() => durableStreamConnection({
     sendUrl, readUrl, sseResilience, backoffOptions,
   }), [sessionId])

   useEffect(() => {
     const controller = new AbortController()
     connection.attachSignal?.(controller.signal)
     return () => controller.abort()
   }, [sessionId, connection])
   ```

3. **Delete the "stay mounted" JSDoc.** The warning at `use-agent-session.ts:40-42` is obsolete; replace with a one-liner noting that route-level `key={sessionId}` is required.

Why this is reliable when the old system wasn't:
- Registry-hoisted subscriptions never unmounted → old SSE leaked. Route-level hook mounts with the route → normal React lifecycle handles teardown.
- `initialMessagesRef` froze the first session's messages. Fresh `history.data.messages` on each mount shows the new session's actual history.
- `useChat({ id: sessionId })` internal id-change behavior is bypassed entirely because the whole `useChat` instance is new on session switch.

### Migration order

Five steps, each shippable independently. Status-on-cards comes last so we never write throwaway fallback code.

1. **Subagent UI cards (static) + teardown of multi-lane machinery.**
   - Collapse subagent lanes into cards in the parent chat.
   - Card renders from the parent message tree only: task description, link to `/sessions/:childId`, final result summary once the completion tool-call result appears.
   - **No live running/idle badge yet** — deliberately. Status plumbing arrives in step 5.
   - Delete `apps/web/src/hooks/session-registry.tsx` and all per-subagent SSE subscriptions.
   - Outcome: SSE connection count drops to 1 (focused chat only).

2. **Fix session-switching in `useAgentSession`.**
   - Key the chat component by `sessionId` at the route level — `<SessionChat key={sessionId} sessionId={sessionId} />`.
   - Replace `initialMessagesRef` (frozen with `useRef`) with fresh `history.data.messages` on each mount.
   - Add an `AbortController` in an effect with `[sessionId]` deps; cleanup aborts the underlying `stream()` call.
   - Remove the "keep mounted via CSS" JSDoc in `use-agent-session.ts:40-42`; that requirement is gone.
   - Outcome: navigating between sessions never leaks an old SSE and never flashes stale messages.

3. **Server: lifecycle stream plumbing.**
   - Add VO state fields (`turnActive`, `activeTurnEpoch`, `turnStartedAt`) — schema in `packages/contracts/src/schemas/agent-session.ts`.
   - Add `packages/contracts/src/schemas/lifecycle.ts` exporting `sessionStatusSchema` + `lifecycleSchema`.
   - Add `apps/server/src/durable-streams/lifecycle-stream.ts` — raw-fetch mirror of `session-stream.ts`.
   - Wrap `AgentSession.message` with the flip + `emit-started` / `finally emit-finished` pattern (see "Server changes" above).
   - Add Fastify proxy `/api/lifecycle/stream` mirroring `agent-session-stream.ts`.
   - Outcome: verifiable by curling the durable stream directly — running sessions emit `status: "running"` events, finished ones emit `status: "idle"`.

4. **Client: wire `StreamDB` + `LifecycleProvider`.**
   - `bun add @durable-streams/state @tanstack/db @tanstack/react-db`.
   - Add `apps/web/src/lib/lifecycle-db.ts` exporting `createLifecycleDb(actorId)`.
   - Add `LifecycleProvider` in `apps/web/src/providers/lifecycle-provider.tsx`; mount at `apps/web/src/routes/__root.tsx` wrapping the outlet in a Suspense boundary.
   - Tolerate initial 404 (stream not created until first session-start); provider renders an empty collection until the first write hydrates it.
   - Outcome: `db.collections.sessions` is live but nothing reads it yet.

5. **Upgrade sidebar + subagent cards with live status.**
   - Sidebar: add `useLiveQuery` overlay for running/idle badge on each session in `use-session-history.ts`'s list.
   - Subagent cards: add `useLiveQuery((q) => q.from({ s: db.collections.sessions }).where(({ s }) => eq(s.id, childId)).findOne())`; render badge.
   - Stuck detection: `and(eq(status, "running"), lt(startedAt, now - 10min))` → "stuck" badge.
   - Outcome: full live status across sidebar and subagent cards. No code from steps 1-4 is rewritten.

**Why this order:** subagent sessions are plain `AgentSession` instances, so once step 3's handler emits lifecycle events, every session (parent + child) is covered by step 5's single `useLiveQuery` upgrade — no special-casing subagent paths.

---

## What We're Not Doing (and Why)

| Option considered | Why skipped |
|---|---|
| Patch-based sync (server materializes messages, stream carries JSON-patch) | No concrete consistency bug it fixes. Revisit only if divergence becomes a problem. |
| Dedicated Restate pubsub for lifecycle | Adds a second streaming system for one use case. Durable Streams covers it. |
| Polling `/statuses` every 3s | Not "subscribe"; misses fast transitions; burns requests. |
| Per-session heartbeats inside VO handlers | Needs timers/loops; messier than a boundary-flip boolean. |
| Keeping the multi-lane `SessionRegistry` | Over-engineered for single-stream-at-a-time UX. |
| Hand-rolled `useSessionStatuses` (REST snapshot + SSE merge) | Replaced by `@durable-streams/state` + TanStack DB. |
| Using State Protocol for chat-content streams too | Tokens/tool chunks are an append-only event log, not keyed entity mutations. Wrong shape. |
| `@durable-streams/client` inside Restate handlers | Its `fastq`/`setTimeout` internals break Restate determinism. Use raw `fetch` server-side. |

### Tracked as follow-up refactors (not in this PR)

- Unifying the three chunk-type aliases (`TanStackChunk` / `StreamChunk` / `BaseEvent`).
- Deleting the TanStack-AI adapter shim in favor of emitting one event schema end-to-end.
- Removing redundant `MESSAGES_SNAPSHOT` emissions in `agent-loop.ts`.

---

## Open Questions (POC-only)

- **Lifecycle stream creation moment:** lazy on first session-start (simplest). Client must tolerate 404 before any session has started — render empty collection and let the first server write hydrate.
- **Stream TTL:** 1 hour placeholder; re-extended on each write. Tune after measuring.
- **Stuck-session recovery:** if `turnActive` stays `true` after an unrecoverable handler crash, derive "stuck" in UI from `turnStartedAt > 10min`. No admin endpoint yet; defer until observed.

---

## References

### Durable Streams + State Protocol (this design's foundation)

- [Durable Streams](https://durablestreams.com) — protocol.
- [`durable-streams/durable-streams` (GitHub)](https://github.com/durable-streams/durable-streams) — monorepo.
- [`@durable-streams/state` README](https://github.com/durable-streams/durable-streams/tree/main/packages/state) — `createStateSchema`, `createStreamDB`.
- [State Protocol specification](https://github.com/durable-streams/durable-streams/blob/main/packages/state/STATE-PROTOCOL.md) — change events, control messages.
- [Durable Streams 0.1.0 announcement](https://electric-sql.com/blog/2025/12/23/durable-streams-0.1.0) — why State Protocol exists.
- [`@durable-streams/client` getting-started skill](../apps/server/node_modules/@durable-streams/client/skills/getting-started/SKILL.md).
- [`@durable-streams/client` reading-streams skill](../apps/server/node_modules/@durable-streams/client/skills/reading-streams/SKILL.md).

### TanStack DB

- [TanStack DB overview](https://tanstack.com/db) — collections, differential dataflow.
- [`@tanstack/react-db`](https://tanstack.com/db/latest/docs/framework/react/overview) — `useLiveQuery`.

### Alternatives evaluated

- [`@restatedev/pubsub`](https://github.com/restatedev/pubsub) — VO-based pubsub, skipped.
- [Restate streaming-responses docs](https://docs.restate.dev/ai/patterns/streaming-responses) — Restate-native pattern, skipped.
- [vercel-labs/open-agents](https://github.com/vercel-labs/open-agents) — subagent-as-collapsed-card UX reference.

### Sibling docs

- [`ARCHITECTURE.md`](./ARCHITECTURE.md) — overall system.
- [`STEP_LEVEL_DURABLE_ARCHITECTURE.md`](./STEP_LEVEL_DURABLE_ARCHITECTURE.md) — turn-loop durability.

---

## Session Log — Implementation Notes

Running record of what actually got built and where the implementation diverged from the design above. Newest entries on top.

### 2026-04-18 — Grey async-subagent cards, React Query rewrite, Fastify lifecycle proxy

**Problem surfaced:** in session `sub_66ef60d8cc234e33`, 9 of 10 async subagent cards rendered grey (never-started) even though the children had completed. Blocking subagents worked; async ones didn't.

**Root cause (architectural, not a bug):** async spawn's tool output declares `status: "running"` as its declared state, so cards depend entirely on the lifecycle stream's `idle` event to flip. Lifecycle stream has a 1-hour TTL. Any card mounted later than that (navigation, refresh hours after a turn, stream eviction) sees an empty stream and has no fallback source of truth. Combined with the original design's *direct* client→durable-streams connection (no proxy), there was no server-side data path to recover from.

**Considered and rejected: TanStack DB Query Collections.** Docs fetched for `syncMode: "on-demand"` + predicate push-down and `writeInsert/writeUpdate` direct-write APIs. Lateral move for our access pattern: our queries are per-id (no SQL-like joins/filters/aggregations over a shared dataset); `queryFn` returning complete state is dangerous for partial batch responses; `writeUpsert` has no epoch-merge semantics and we have real out-of-order arrivals; no built-in batch-coalesce. The only real draw (`writeUpsert` over `setQueryData`) doesn't offset the added dependency surface. Query Collections wins when you later need live SQL-shaped queries over a collection — not today.

**Chosen architecture — VO state is authoritative, two data paths merge into one React Query cache:**

1. **VO `getStatus` shared handler.** `AgentSession` gained `turnActive: boolean`, `turnStartedAt: number`, `lastStatus: "ok" | "error" | "cancelled"` state fields. A `restate.handlers.object.shared` handler reads them and returns a `SessionStatus | null` snapshot derived from `turnEpoch` presence (never-messaged → null). Shared handlers don't take the VO lock → fan-out reads run fully in parallel.
2. **oRPC batch endpoint `getSessionStatuses({sessionIds})`.** Fan-out `Promise.all` of per-id `restate.objectClient(...).getStatus()` calls. Per-id failure → `logger.warn` + null (one bad id can't fail the whole batch).
3. **Client dataloader.** `apps/web/src/lib/session-status/loader.ts` — microtask-coalesced batch: multiple `load(id)` calls in the same tick resolve via a single RPC. Each card mounting contributes its id to one shared `sessionIds[]`.
4. **Lifecycle stream carries full `SessionStatus` envelopes.** Server emits `{status: "running"|"idle"|"error", epoch, startedAt, lastStatus?}` via `lifecycleSchema.sessions.upsert(...)` on turn start and in `finally`. Client subscribes via `@durable-streams/client` and pushes each event to the React Query cache with `setQueryData`.
5. **Epoch merge via `structuralSharing`.** A stale queryFn response can land after a higher-epoch stream push; `mergeByEpoch(existing, incoming)` keeps the winner. Placed on `useQuery.structuralSharing` rather than inside `setQueryData` — React Query runs it for *both* queryFn results and setQueryData writes, giving one merge site. Stale pushes return the existing reference → no re-render.

**Replaced the `@durable-streams/state` + TanStack DB lifecycle module** wholesale. Deleted `apps/web/src/db/lifecycle/`. Removed `@durable-streams/state`, `@tanstack/db`, `@tanstack/react-db` from `apps/web/package.json`. (`@durable-streams/state` stays in `packages/contracts` since the VO's `upsert(...)` emit helper is shared with the server.)

**Lifecycle stream is now proxied through Fastify.** Earlier note said the client talks to durable-streams directly. Reverted: `apps/server/src/routes/lifecycle-stream.ts` (`GET /api/actors/:actorId/lifecycle-stream`) now mirrors the agent-session proxy. Benefits: single origin for CORS, no `VITE_DURABLE_STREAMS_URL` in web env, future auth hook lives on one boundary. The two proxy routes share `apps/server/src/routes/_durable-stream-proxy.ts` — `DURABLE_STREAM_EXPOSED_HEADERS` constant, `getCorsHeaders`, `isExpectedStreamClose`, SSE-hijack + buffered-JSON paths. `apps/server/src/index.ts` imports the constant for its cors plugin config so the exposed-headers list lives in exactly one place.

**Gotchas that bit us:**

- **`undefined` breaks React Query.** The dataloader originally resolved `undefined` for sessions the backend didn't know about. React Query rejects `undefined` as a query result ("Query data cannot be undefined"). Fixed by resolving `null`. Type propagated through `loader.ts`, `merge.ts`, `use-session-status.ts`, `provider.tsx`.
- **`Readable.fromWeb` drops short JSON bodies.** The non-SSE path of both proxies silently dropped `[]` to 0 bytes when piping upstream. Switched to `.text()` + `reply.send(body)`.
- **`ERR_CONTENT_DECODING_FAILED` after `.text()`.** `.text()` decompresses upstream gzip automatically. Forwarding the upstream's `content-encoding: gzip` header then causes the browser to re-decode a plaintext body and fail. Strip `content-encoding` alongside `connection`/`transfer-encoding`/`content-length`/`access-control-*` when forwarding headers.
- **Restate client returns `PromiseLike`, not `Promise`.** `objectClient(...).getStatus().catch(...)` won't type-check. Wrap in a `try/catch` helper (`readStatus(id)` in `routers/index.ts`).
- **Redundant `ensureLifecycleStream` calls.** We had three: the VO on every turn (needed), the oRPC `ensureLifecycleStream` handler (called from the client before subscribing, needed), and the Fastify proxy route (dead — client already ensured before hitting it, and reconnects would re-issue the PUT every time). Dropped the proxy-side call.

**Files added:**
- `packages/contracts/src/schemas/lifecycle.ts` gained `GetSessionStatusesInputSchema` / `GetSessionStatusesResponseSchema` (batch limit 100).
- `packages/contracts/src/contracts/index.ts` gained the `getSessionStatuses` route.
- `apps/web/src/lib/session-status/` — 7-file module (`index.ts`, `query-key.ts`, `merge.ts`, `loader.ts`, `lifecycle-stream.ts`, `provider.tsx`, `use-session-status.ts`).
- `apps/server/src/routes/_durable-stream-proxy.ts` — shared SSE/JSON proxy helper.

**Files modified:**
- `apps/server/src/restate/services/agent-session.ts` — new state fields, `deriveStatusSnapshot(...)`, `classifyError(...)`, `getStatus` shared handler, `finally` block sets `turnActive=false`, `lastStatus`, emits terminal lifecycle event.
- `apps/server/src/routers/index.ts` — `getSessionStatuses` handler, `readStatus` helper, switched to pino `logger` for per-id failures, `AGENT_SESSION` constant.
- `apps/server/src/routes/{agent-session-stream,lifecycle-stream}.ts` — both now ~15 lines of schema+path wiring calling `proxyDurableStream(...)`.
- `apps/web/src/routes/__root.tsx` — `SessionStatusProvider` instead of `LifecycleProvider`.
- `apps/web/src/components/{chat-sidebar,subagent-preview}.tsx` — import switched from `@/db/lifecycle` to `@/lib/session-status`; hook API unchanged.
- `packages/env/src/web.ts` — `VITE_DURABLE_STREAMS_URL` removed (no remaining consumers).

**Important decisions recorded for future sessions:**

- **State-Protocol envelope type stays inline in web code.** `lifecycle-stream.ts` declares a 6-line `LifecycleEvent` interface rather than importing `ChangeEvent<T>` from `@durable-streams/state`. Reason: adding the package back to `apps/web/package.json` costs more than the duplication. Revisit if we add a second StreamDB-style consumer.
- **`structuralSharing` is the single merge site.** `applyStatus` calls `setQueryData(key, incoming)` without an updater; React Query invokes `structuralSharing(old, incoming)` for both queryFn results and `setQueryData` writes, and `mergeByEpoch` short-circuits stale pushes by returning `existing`. Previous two-site merge was redundant.
- **`SessionStatusView` keeps optional fields + `isRunning`/`isStuck`.** Reviewer flagged it as sprawl. Kept because callers (sidebar, subagent cards) read 4+ of the 6 fields, and flattening to `{status: SessionStatus | null, isRunning, isStuck}` would force every consumer to optional-chain through `.status.status`. Re-evaluate when a third consumer is added.
- **`isStuck` stays render-time computed.** Still no interval. Same reasoning as the prior log entry.
- **Per-card RPC storm is already amortized.** Microtask coalescing turns N cards mounting in the same tick into one RPC. `staleTime: Infinity` means remount after navigation (within `gcTime`, default 5min) reuses the cache. Evictions past 5min trigger a fresh batch, which is acceptable.

**Verification.** `bun run check-types` clean on server + contracts; pre-existing errors in `prompt-input.tsx` / `spinner.tsx` unrelated. `bunx ultracite check` clean on all touched files. End-to-end verified: browser Network panel shows exactly 2 EventStreams (content + lifecycle); card for `sub_ea0eeb162cc9b32a` flipped grey → completed via live stream push; grey cards that remain correspond to sessions whose VO state is gone (Restate instance was reset earlier) or whose lifecycle events were evicted — those are legitimately "unknown" and intentionally render as pending.

### 2026-04-18 — Replay flicker + agent loader pass

**Problem surfaced:** after the five-step migration landed, navigating into a session caused every historical message and tool call to materialize one-by-one in fast succession. Initially suspected a CSS fade animation — removing it exposed the real cause: the content stream was replaying the entire event log from offset 0 on every mount, and `useChat` was applying each chunk incrementally.

**Fix (two layers):**

1. **`OffsetStore` option on `durableStreamConnection`** (`apps/web/src/lib/durable-stream-connection.ts`). Optional `{ get, set }` pair — `subscribe()` seeds `state.offset` from `get()` on first batch and pushes every batch's offset via `set()`. A module-level `Map<sessionId, offset>` in `use-agent-session.ts` memoizes per-session so remounting (navigate A → B → A) resumes from the tail instead of re-replaying. First-ever visit still has no cached offset.
2. **`skipReplay` option on `durableStreamConnection`.** When true AND no cached/explicit offset, the subscribe loop silently drains batches until `upToDate` flips before entering the live yield phase. This handles the *first* visit — K/V `getHistory` is already the source of truth via `initialMessages`, so re-applying historical chunks is redundant and visually destructive. Reconnects (offset present) still replay the gap so missed live events aren't discarded.
3. The subscribe loop was refactored into a three-state machine (`drain → snapshot → live`) via a pure `processBatch(phase, snapshotMessages, batch)` helper to keep cognitive-complexity lint under ceiling while supporting all three modes (`skipReplay`, `emitSnapshotOnSubscribe`, plain live).

**Known edge case:** if a session is actively streaming when you open it, `skipReplay` means you join at the live tail and miss tokens that streamed before you subscribed. K/V pins the final turn state at `ctx.set("messages", pinnedMessages)`, so a refresh after the turn completes recovers them. Acceptable for POC; revisit if "join-in-progress" UX becomes important.

**Visual refresh — `AgentProgress` component** (`apps/web/src/components/agent-progress.tsx`):
- Single rotating conic-gradient ring (transparent → signal → transparent, masked into a thin 18% annulus) paired with a 2.4s breath.
- Replaces the five prior running indicators (ping-dot, border-spinner, pulse-dot, `Radio` + breath, tool `animate-spin`) across `subagent-preview.tsx` card, `chat-sidebar.tsx` row, `routes/index.tsx` `StatusPill` / `StreamingIndicator` / `ToolStatusIcon`.
- `.rekn-ring` utility + `rekn-ring-spin` / `rekn-ring-breath` keyframes live in `apps/web/src/index.css`. `prefers-reduced-motion` drops the rotation and keeps the breath.
- `Loader2` is retained only for the pure-HTTP `connecting` state in `ChatBootShell` / `StatusPill` — that's a transport concern, not an agent one.

**Dropped:** the `animate-fade-up` entry animation and its keyframes. It was re-playing on every remount (session switch triggers full unmount via `key={sessionId}`) and masking the replay bug as "ambient motion."

### 2026-04-18 — Migration landed (steps 1–5)

All five migration steps completed. Key deviations from the original plan:

- **Routes.** The plan assumed `/sessions/:sessionId`; the codebase has a single `/` route with `?session=<id>` search param (`apps/web/src/routes/index.tsx`). `key={sessionId}` applied at the `ChatView` boundary inside `ChatPage` — equivalent semantics, no file-tree restructure.
- **`@durable-streams/state` version.** Plan said 0.1.0; current released version is **0.2.5** with peer-dep `@tanstack/db >= 0.5.0`. Dependencies installed via `bun add <pkg>@latest`, not hand-edited into `package.json`.
- **Client bypasses the Fastify proxy for the lifecycle stream.** `createLifecycleDb` hits the durable-streams server directly via `VITE_DURABLE_STREAMS_URL`. CORS is already correct (the durable-streams server exposes `Stream-*` headers via `Access-Control-Expose-Headers`) and there is nothing for a proxy to add beyond an extra hop. The content stream still goes through the Fastify proxy at `/api/agent-sessions/:id/stream` because that route also performs `ensureSessionStream` before forwarding.
- **`LifecycleProvider` no longer suspends.** The plan called for `db.preload()` inside a Suspense boundary. Reality: the first-ever actor has no lifecycle stream yet → the browser's direct subscription gets 404 → the StreamDB consumer can't recover (it flips `consumerStarted = true` *before* the network throw, so retries are a no-op). The provider now calls `db.preload().catch(() => {})` and renders children with an empty collection; the server's first `ensureLifecycleStream(actorId)` + `appendLifecycleEvent` call during the next turn hydrates it from then on.
- **State Protocol events use `upsert`, not `update`.** The plan's snippet emitted `lifecycleSchema.sessions.update(...)`. The library's dispatcher only coerces `upsert` → insert/update based on key existence (`@durable-streams/state` dist/index.js:146). For a brand-new session id, `update` would reach TanStack DB's `write(value, "update")` on a missing row and silently drop (or throw, aborting the whole stream). `upsert` is the correct shape for "apply state, create if missing."
- **Sticky `actorId` on VO state with shape-tolerant extraction.** `AgentSession.message` accepts two payload shapes (`TanStackChatInput` puts `actorId` in `data.actorId`; the subagent/legacy path puts it at the top level). A small `extractActorId(input)` helper handles both. First message writes to `ctx.set("actorId", ...)`; subsequent messages honor the stored value and ignore divergent input.
- **`SubagentResultCard` navigates instead of opening a side panel.** Clicking a subagent card routes to `/?session=<agentId>` via `useNavigate`. The original plan's side-panel approach would have required a second live stream per open subagent — incompatible with the "two-connection budget" goal. Deep-linking to the child session is also a better UX for "open in new tab."

**Files landed:**

- **New server.** `apps/server/src/durable-streams/lifecycle-stream.ts` (raw-fetch PUT/POST mirroring `session-stream.ts`), `apps/server/src/routes/lifecycle-stream.ts` (SSE-hijack proxy; present but currently unused by the client).
- **New contracts.** `packages/contracts/src/schemas/lifecycle.ts` with `SessionStatusSchema`, `lifecycleSchema`, `ActorIdSchema`.
- **VO state extended.** `apps/server/src/restate/services/agent-session.ts` gained `actorId`, `turnActive`, `activeTurnEpoch`, `turnStartedAt` fields and wraps the existing loop with `emit-started` (producerSeq 0) / `finally emit-finished` (producerSeq 1). `classifyError` tags `TerminalError` code 409 as `cancelled`.
- **New client DB folder.** `apps/web/src/db/lifecycle/` containing `client.ts` (`createLifecycleDb`), `provider.tsx` (`LifecycleProvider` + `useLifecycleDb` via React 19 `use()` on context), `use-session-status.ts` (`useSessionStatus(sessionId)` hook), barrel `index.ts`. Convention: one folder per logical StreamDB under `apps/web/src/db/<name>/`.
- **Shared `actorId` util.** `apps/web/src/lib/actor-id.ts` extracts `getOrCreateActorId` so both `__root.tsx` (provider mount) and `use-agent-session.ts` read the same localStorage UUID.
- **Deletions.** `apps/web/src/hooks/session-registry.tsx` and every consumer of `useRegisteredSession`.

**Verification.** `bun run check-types` + `bun run lint` clean. End-to-end smoke (dev servers) left to the user per convention.

### Known outstanding items

- `isStuck` is computed at render time from `Date.now() - startedAt > 10min`. It only flips when something else re-renders the component — no interval. Fine for the POC; promote to `setInterval(1s)` in the hook if accuracy matters.
- Offset cache in `use-agent-session.ts` is module-level, not persisted. Page reload loses the cache → first-subscribe-after-reload pays the replay cost (mitigated by `skipReplay: true`). Persisting to `localStorage` is trivial if needed.
- ~~Lifecycle Fastify proxy is unused~~ — resolved 2026-04-18. Client now routes through `/api/actors/:actorId/lifecycle-stream` and shares `_durable-stream-proxy.ts` with the agent-session route.
- `applyChunksToMessages` in `durable-stream-connection.ts` only understands `TEXT_MESSAGE_START` / `TEXT_MESSAGE_CONTENT`. Re-enabling `emitSnapshotOnSubscribe` would silently drop tool-call and reasoning chunks from the rebuilt snapshot. Not a concern with `skipReplay: true`, but worth flagging before any future re-enable.
