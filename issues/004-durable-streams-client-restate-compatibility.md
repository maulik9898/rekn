# Issue 004 — `@durable-streams/client` is usable inside Restate handlers (the existing comment is wrong)

**Status:** RESOLVED — 2026-04-19
**Branch:** `poc/agent-orchestration`

## Resolution

Refactor landed in `apps/server/src/durable-streams/{transport,session-stream,lifecycle-stream}.ts` and `apps/server/src/agent/lib/{stream-publisher,agent-loop}.ts`. Probe artifacts deleted (see cleanup checklist below).

Lib gotchas worth remembering — all validated against `@durable-streams/client` source:

- `IdempotentProducer.append()` is fire-and-forget. Errors only arrive via `onError` — latch the first one and rethrow on `flush()` so callers see write failures.
- `producer.detach()` swallows its internal flush errors. The real delivery guarantee is an explicit `await flush()` *before* return; `detach()` is just resource cleanup. `close()` would seal the stream forever — don't use it.
- `autoClaim: true` on a 403 jumps to `server-reported epoch + 1`, NOT `requested epoch + 1`.
- `IdempotentProducer` calls plain `fetch` (not the handle's backoff-wrapped one). Cap retries (`maxRetries: 5`) so a downed streams server fails fast into Restate's retry layer instead of looping forever (default is `Infinity`).

The body below is preserved as the historical record of the probe experiments.

---
**Impacted components:**
- `apps/server/src/durable-streams/session-stream.ts` (raw-fetch writer, misleading comment at lines 7-14)
- `apps/server/src/durable-streams/lifecycle-stream.ts` (raw-fetch writer with hand-rolled idempotency via deterministic txid)
- `apps/server/src/agent/lib/stream-publisher.ts` (`createChunkPublisher` — manual seq counter + producer headers)
- `apps/server/src/agent/lib/agent-loop.ts` (the consumer of `createChunkPublisher`)

---

## Purpose of this document

Capture the experimental findings from the `StreamProbe` sandbox so future agents picking up the chunk-publisher refactor don't have to re-derive them. **The test code under `apps/server/src/restate/services/stream-probe.ts` and `apps/server/src/routes/stream-probe.ts` was added solely to prove these claims and should be removed once the refactor lands** (cleanup checklist at the bottom).

---

## Background — the claim under test

`apps/server/src/durable-streams/session-stream.ts:7-14` documents:

> We bypass the `@durable-streams/client` library entirely because it uses internal async patterns (fastq, setTimeout) that are incompatible with Restate's deterministic execution runtime. Raw fetch works perfectly inside Restate handlers.

Same reasoning shows up in `lifecycle-stream.ts:28-35`, which explains why lifecycle events skip the idempotent-producer envelope (using a deterministic `txid` from `ctx.rand.uuidv4()` instead).

The result: `apps/server/src/agent/lib/stream-publisher.ts` re-implements producer-id / epoch / sequence headers by hand, calls raw `fetch`, and maintains its own seq counter in JS scope.

If the claim is correct, that complexity is unavoidable. If it's wrong, all of it can be replaced by `IdempotentProducer` from the lib.

---

## Test apparatus

A sandbox Restate service `StreamProbe` was added with several handlers, each pinned to one variable in producer lifecycle / call-site placement:

| Handler | Producer lifecycle | Append/flush placement | Hypothesis |
|---|---|---|---|
| `simpleAppend` | n/a (`DurableStream.append()` directly) | inside one `ctx.run` | Library's basic call survives Restate at all |
| `producerInsideRun` | constructed + flushed + closed inside ONE `ctx.run` | inside that same `ctx.run` | Producer scoped per ctx.run is replay-safe |
| `producerInsideRunReplay` | same as above + 15s mid-flight pause | inside one `ctx.run` | Verifies dedup catches resends after process kill |
| `producerAcrossRuns` | producer in handler scope; `append()` + `flush()` **inside** each iteration's `ctx.run` | inside many sequential `ctx.run` blocks | Artificial control case — split internal state across journal entries |
| `productionLike` | producer in handler scope; `append()` + `flush()` happen **between** `ctx.run` boundaries | outside `ctx.run`, between LLM-step batches | **This is the exact shape `agent-loop.ts:70` uses today** |
| `productionLikeReplay` | same as `productionLike` + 15s pause between steps 1 and 2 | outside `ctx.run` | Replay safety of the production shape |

Probe writes go to `<DURABLE_STREAMS_URL>/probe/<streamId>` (kept off prod namespaces). A `POST /probe/stream/:variant` route invokes the handler via Restate ingress, reads the stream back via `@durable-streams/client`'s `stream()`, and returns a structured `ProbeReport` with counts, duplicates, gaps, and `verdict: "pass" | "fail"`. A `GET /probe/stream/:variant/readback?streamId=...` endpoint lets you re-verify after a manual replay. Runner script: `apps/server/scripts/probe-streams.ts`.

Pseudo-code of the production-shaped probe (the one that mirrors `agent-loop.ts`):

```ts
// stream-probe.ts — productionLike handler
async (ctx, { streamId }) => {
  const handle = await DurableStream.create({ url: probeUrl(streamId), contentType: "application/json" });
  const producer = new IdempotentProducer(handle, "rekn-stream-probe", {
    autoClaim: true,
    onError: (err) => errors.push(describe(err)),
  });

  for (let step = 0; step < STEPS; step++) {
    // LLM call lives inside ctx.run — exactly like tanstack-durable-chat.ts:40
    const chunks = await ctx.run(`llm-${step}`, () => Promise.resolve(makeChunkBatch(step)));

    // append + flush happen OUTSIDE ctx.run, between LLM-step boundaries —
    // exactly like createChunkPublisher is consumed in agent-loop.ts:110-118
    for (const chunk of chunks) producer.append(JSON.stringify(chunk));
    await producer.flush();
  }

  await producer.close();
}
```

For the replay variant, the same handler pauses 15s after step 1; the operator SIGKILLs the rekn process during the pause; Restate redelivers the invocation after restart and the SDK replays the journal.

---

## Environment

- Durable Streams: `DurableStreamTestServer` started by `apps/server/src/durable-streams/local-server.ts` — **file-backed via LMDB** at `apps/server/data/streams/streams/<base64(path)>~…/segment_00000.log`. State survives rekn process restart.
- Restate: dockerized at `host.docker.internal:9070` (admin) / `:8080` (ingress). Restate handler endpoint at `host.docker.internal:9080`.
- Producer-Id used: stable `"rekn-stream-probe"` across every invocation (so the server can dedupe across replays).
- `autoClaim: true` so each fresh process claims an epoch slot deterministically.

---

## Results — layer 1 (no replay, single invocation)

Run via `bun run apps/server/scripts/probe-streams.ts` plus a one-off POST for the production variants.

| Variant | Wrote | Read | Duplicates | Gaps | Verdict |
|---|---|---|---|---|---|
| `simpleAppend` | 10 | 10 | — | — | ✅ pass |
| `producerInsideRun` | 10 | 10 | — | — | ✅ pass |
| `producerAcrossRuns` | 10 (handler reported) | **1** | — | 1..9 | **❌ silent loss** |
| `productionLike` (3 steps × 5 chunks) | 15 | 15 | — | — | ✅ pass |

Restate journal for the failing case (`producerAcrossRuns`, invocation `inv_17D2WtWFidzM7mRaxweqhApHcKEkovoaUp`):

```
0:  Command: Input
1:  Command: Run "append-0"   ← all 10 ctx.run blocks executed
2:  Notification: Run             and notified back to Restate
3:  Command: Run "append-1"        as completed
…
19: Command: Run "append-9"
20: Notification: Run
21: Command: Output
status = completed
```

Restate is happy. The producer reported success on every `append()` (it's fire-and-forget; errors come via `onError`, which never fired). But only 1 of 10 events reached the durable streams server. **Whatever's broken about that pattern, it's silent.** The hypothesis is that something about Restate's interception of side effects inside a `ctx.run` closure interferes with the producer's internal microtask scheduling between batches — but we did not pursue a root cause because the production shape doesn't use this pattern.

The key observation: **the only failing pattern (`producerAcrossRuns`) is the one we artificially built. The pattern we actually use in `agent-loop.ts` (`productionLike`) works cleanly.**

---

## Results — layer 2 (Restate replay via process kill)

Manual procedure: kick off the variant; SIGKILL the rekn process during the mid-handler 15s JS sleep; restart the dev server; re-register the deployment with Restate (`POST /deployments` with `force: true, use_http_11: true`); poll `sys_invocation` until status flips from `backing-off` → `running` → `completed`; read the stream back.

### `producerInsideRunReplay`

```json
{"verdict": "pass", "expected": 10, "read": 10, "duplicates": [], "gaps": []}
```

Raw events showed the smoking gun in the timestamps:

```
indices 0-4  → ts = 1776565802181   ← FIRST attempt, before kill
indices 5-9  → ts = 1776565864260   ← 62 seconds later, after replay
```

What happened:
1. First attempt wrote 5 events at producer seq 0–4. Persisted to LMDB.
2. SIGKILL during the 15s sleep.
3. Restart + Restate redeliver. Closure re-runs from scratch in a fresh JS process.
4. New producer instance, `autoClaim: true` claims the same epoch slot. Re-appends seq 0–4 → **server-side dedup matches** by (Producer-Id, Epoch, Seq) and suppresses them (no new ts). Then the 15s sleep runs uninterrupted. Then seq 5–9 are appended fresh → 5 new events at the post-restart timestamp.

### `productionLikeReplay`

```json
{"verdict": "pass", "expected": 15, "read": 15, "duplicates": [], "gaps": []}
```

Same timestamp story:

```
indices 0-9   → ts ≈ 1776566505xxx   ← FIRST attempt (steps 0+1), before kill
indices 10-14 → ts = 1776566578143   ← ~72s later, after replay
```

What happened:
1. First attempt completed steps 0 and 1 → 10 events on disk.
2. SIGKILL during the inserted 15s pause.
3. On replay, `ctx.run("llm-0")` and `ctx.run("llm-1")` returned cached chunk arrays from the journal (no LLM re-execution).
4. The handler then iterated those cached chunks and called `producer.append()` on them again outside `ctx.run` → all 10 resends were suppressed by server-side dedup (no new ts for indices 0–9).
5. `ctx.run("llm-2")` was not in the journal → executed fresh, returned 5 chunks, producer appended → 5 brand-new events at the post-restart timestamp.

This is end-to-end proof that the `agent-loop.ts` shape (producer in handler scope, appends between `ctx.run` boundaries) is replay-safe with `IdempotentProducer`.

---

## Restate journal cross-check (productionLike)

```
0:  Command: Input
1:  Command: Run "llm-0"
2:  Notification: Run
3:  Command: Run "llm-1"
4:  Notification: Run
5:  Command: Run "llm-2"
6:  Notification: Run
7:  Command: Output
status = completed
```

Three clean ctx.run entries — exactly what `tanstack-durable-chat.ts:40` produces today. Nothing exotic, no special handling needed.

---

## Verdict matrix (final)

| Variant | Layer 1 | Layer 2 | Verdict |
|---|---|---|---|
| `simpleAppend` | ✅ | (would dup, no envelope) | one-shot writes only |
| `producerInsideRun` | ✅ | ✅ | viable, scoped per ctx.run |
| `producerAcrossRuns` | ❌ silent loss | n/a | **avoid — append/flush inside ctx.run breaks the producer** |
| `productionLike` | ✅ | n/a | viable |
| `productionLikeReplay` | ✅ | ✅ | **viable, replay-safe — matches our shape** |

---

## Conclusions

1. **The "incompatible with Restate" comment in `session-stream.ts:7-14` is wrong about both the why and the conclusion.** The library works fine in our actual usage shape, on first run AND across Restate replays.
2. The only pattern that actually breaks is `producer.append()` + `producer.flush()` *inside* a `ctx.run` closure — which we don't do anywhere in production code.
3. Server-side deduplication by `(Producer-Id, Epoch, Seq)` correctly handles re-execution after Restate replay, as long as the Producer-Id is stable across attempts (it is — we use deterministic strings) and `autoClaim: true` lets a fresh process re-acquire the same epoch.
4. The existing manual writer is correct — it survives replay too (seq counter resets to 0 each invocation, same headers → server dedupes). This is **not a correctness fix**; it is **a "delete code we maintain in favor of code the lib maintains" cleanup**.

---

## Refactor opportunity (not started)

### Sketch — replace `createChunkPublisher` with `IdempotentProducer`

`apps/server/src/agent/lib/stream-publisher.ts` becomes a thin shim over the lib:

```ts
// stream-publisher.ts — proposed
import { DurableStream, IdempotentProducer } from "@durable-streams/client";

export async function createChunkPublisher(sessionId, producerId, turnEpoch) {
  const handle = await DurableStream.create({
    url: sessionStreamUrl(sessionId),
    contentType: "application/json",
    headers: authHeaders(),
  });
  const producer = new IdempotentProducer(handle, producerId, {
    autoClaim: true,
    epoch: turnEpoch,                  // pin to the VO's turn epoch
    onError: (err) => logger.error({ err }, "producer error"),
  });

  return {
    push(chunk) {
      producer.append(JSON.stringify(sanitizeChunkForStorage(chunk)));
    },
    flush: () => producer.flush(),
    close: () => producer.close(),
    pushAndMaybeFlush(chunk) {
      producer.append(JSON.stringify(sanitizeChunkForStorage(chunk)));
      if (FLUSH_EVENT_TYPES.has(chunk.type)) return producer.flush();
      return Promise.resolve();
    },
  };
}
```

Net deletes: the entire seq counter, `producerHeaders()`, `appendSessionChunk`, `appendSessionChunkBatch`, the buffer logic in `createChunkPublisher`, and the manual `appendStreamEvents` raw-fetch helper if no other call site needs it. Replace with library batching/pipelining/dedup.

### Sketch — `appendLifecycleEvent`

Two options:

**Option A** — keep raw fetch + `txid` (status quo). It works and the `lifecycle-stream.ts:28-35` comment correctly explains why bare appends with deterministic txids are fine for this single-event-per-write use case.

**Option B** — use the lib too:

```ts
const handle = await DurableStream.create({ url, contentType: "application/json", headers, ttlSeconds: 3600 });
const producer = new IdempotentProducer(handle, `lifecycle-${actorId}`, { autoClaim: true });
producer.append(JSON.stringify(event));
await producer.flush();
await producer.detach();
```

Marginal win for lifecycle since we write one event at a time; not worth the change unless we're already in there for issue 003.

### Required care

- **Producer-Id stability** is load-bearing. The proposed sketch uses `producerId = sessionId`; `agent-loop.ts:70` already does this. Keep it deterministic.
- **`epoch` pinning vs. `autoClaim`**: in the test we used `autoClaim: true` without explicit epoch. For the chunk publisher it's safer to pin `epoch: turnEpoch` (from VO state) so two concurrent producer instances on the same session can't both think they own the slot. `autoClaim: true` can stay as a fallback for the case where a previous turn left a higher epoch behind.
- **Don't move append/flush inside `ctx.run`.** This is the one demonstrated failure mode. Keep them in handler scope.

---

## Cleanup checklist (when refactor lands or experiment is closed without action)

Delete these probe artefacts:

- `apps/server/src/restate/services/stream-probe.ts`
- `apps/server/src/routes/stream-probe.ts`
- `apps/server/scripts/probe-streams.ts`
- the `streamProbe` entry in `apps/server/src/restate/endpoint.ts`
- the `registerStreamProbeRoutes` call in `apps/server/src/index.ts`
- `tasks/stream-probe-strategy.md` (operator notes for the probe)
- LMDB stream dirs created during testing under `apps/server/data/streams/streams/L3Byb2JlL...` (base64-encoded `/probe/...` paths)

If we keep the manual writer and **don't** refactor, this issue is closed by:
- Updating the misleading comment in `session-stream.ts:7-14` to read something like:
  > Hand-rolled producer-header writes via raw fetch. We could swap this to `IdempotentProducer` from `@durable-streams/client` (verified compatible with Restate handlers in `productionLike`/`productionLikeReplay` probes — see issues/004); kept manual for now to minimize changes.
- Optionally de-duplicating URL/header plumbing between `session-stream.ts` and `lifecycle-stream.ts` into a tiny `raw-stream-client.ts` helper.

---

## Files to inspect / touch when actioning

| Path | Role |
|---|---|
| `apps/server/src/durable-streams/session-stream.ts` | Manual writer; misleading comment at lines 7-14 |
| `apps/server/src/durable-streams/lifecycle-stream.ts` | Bare-append + deterministic txid pattern |
| `apps/server/src/agent/lib/stream-publisher.ts` | `createChunkPublisher` — manual seq + buffer |
| `apps/server/src/agent/lib/agent-loop.ts` | Consumer at `:70`, `:77`, `:86`, `:112`, `:118` — confirms publisher ops happen between `ctx.run` boundaries (the `productionLike` shape) |
| `apps/server/src/agent/lib/tanstack-durable-chat.ts` | The `ctx.run("llm:N")` site at `:40` whose chunks get appended outside the run |

---

## Related

- `issues/003-lifecycle-stream-ephemeral-status-loss.md` — different problem (TTL eviction of lifecycle stream); shares the lifecycle write path. Any refactor here should leave room for fix D (snapshot-on-subscribe) over there.
