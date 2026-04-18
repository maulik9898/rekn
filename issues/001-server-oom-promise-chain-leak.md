# Issue 001 — Server OOM under subagent fan-out (Promise chain leak)

**Status:** RESOLVED — patch verified under 3× parallel heavy workload (2026-04-18)
**Branch:** `poc/agent-orchestration`
**First observed:** 2026-04-17
**Severity:** Dev backend crashes within 5–10 min under 1+8 subagent workload
**Impacted component:** `apps/server` (Fastify + Restate handlers)

---

## TL;DR — Root cause and fix

**Root cause:** A memory leak in **`@tanstack/ai@0.10.2`**, in `activities/chat/tools/tool-calls.ts`'s `executeWithEventPolling`. The function re-raced a long-lived `executionPromise` against a fresh 10 ms `setTimeout` every iteration:

```js
while (!state.done) {
  await Promise.race([executionWithFlag, new Promise((resolve) => setTimeout(resolve, 10))]);
  ...
}
```

`Promise.race` attaches a new `PromiseReaction` to every input promise on each call. Because `executionWithFlag` was long-lived (it wraps a Restate-suspended `ctx.run(...)` that can stay pending for many minutes), reactions accumulated on it at ~100/sec per active tool call. With 234 concurrent suspended calls, the reaction chain grew to ~26.7M retained Promise objects totalling ~2.4 GB before the process crashed at the V8 4 GB heap limit.

**Fix (Attempt #4):** Attach the state-tracking `.then` handlers to `executionPromise` **once** and poll with a plain `setTimeout` sleep — no per-iteration race against the long-lived promise. Error propagation preserved via a second `.then` callback.

Patched locally via `bun patch @tanstack/ai@0.10.2`; stored in `patches/@tanstack%2Fai@0.10.2.patch` and referenced from root `package.json` `patchedDependencies` so it survives `bun install`.

**Verification:**
- Pre-patch (same 1+8 workload): heap hit 1.5 GB in 4 min, crashed at 4 GB in ~5–10 min.
- Post-patch: under **3× parallel** of a **10× heavier** workload (3 sessions × 4+4 top-level × 10 children = ~240 grandchildren × 20 tool calls = ~14 400 tool invocations), heap plateaued at **~280 MB** (peak 291 MB) and oscillated in a narrow band for 20+ minutes with active GC reclamation. Zero signs of leak.

**Upstream status:** Bug is present on `TanStack/ai` `main` (commit `c780bc1277`), unreported, introduced by PR #293 "Tools/custom events dispatch" (merged 2026-02-20). Next step: file an upstream issue + PR.

**Still-open follow-ups:**
- File upstream bug + PR to `TanStack/ai`.
- Remove temporary probes once upstream PR lands: `/debug/memory` endpoint and `SIGUSR2` handler in `apps/server/src/index.ts`; `[leak-probe]` log lines in `apps/server/src/agent/lib/build-agent-tools.ts`.
- Consider bumping `@restatedev/restate-sdk` 1.12 → 1.13 (unrelated to this leak, just hygiene).

---

## Purpose of this document

This file is the **shared memory** for the OOM investigation across agent sessions. Every agent (Claude, Codex, subagents, future sessions) that picks this up should:

1. Read the **Evidence log** and **Attempts log** before proposing anything.
2. Append a new entry to **Attempts log** for every hypothesis tested — include what was tried, the exact diff/commands, the observed result, and whether it helped / was neutral / caused regression.
3. Update **Current hypotheses** as evidence shifts.
4. Update **Status** if the issue is resolved or narrowed.
5. Never silently delete historical entries — they exist so we don't repeat failed attempts or lose context when the retainer tree finally points at something surprising.

Keep entries concrete: file:line references, actual commands, actual output numbers.

---

## Problem statement

Dev backend (`apps/server`) crashes with:

```
FATAL ERROR: Ineffective mark-compacts near heap limit
Allocation failed - JavaScript heap out of memory
```

Crash happens at the Node default V8 heap limit (~4 GB old-space). Reproduces reliably under a stress workload of **1 parent agent + 8 subagents** doing repeated tool-calls.

Time to crash: 5–10 minutes of sustained activity.

---

## Environment

- Node: v22.18.0 (via nvm)
- Restate SDK: `@restatedev/restate-sdk@1.12.0`
- Dev command: `node --import tsx --watch --heapsnapshot-near-heap-limit=2 src/index.ts`
- Durable Streams: in-memory (`DurableStreamTestServer`) with LMDB metadata
- Reproduction workload: see `Reproduction` section below.

---

## Reproduction

User-level stress prompt (creates 2× `createSubagent` calls, one blocking × 4 tasks + one async × 4 tasks; each child does ≥20 tool calls):

> "I am stress-testing the subagent orchestration system. Launch 4 BLOCKING subagents in a SINGLE createSubagent call, then 4 ASYNC subagents in a SINGLE createSubagent call. Each subagent must perform AT LEAST 20 real tool calls (mix of getTime, getWeather, rollDice, unitConvert, createReminder, searchContacts). …"

Full prompt archived in conversation log for session `session-1a2a4034`.

---

## Evidence log (append-only, newest at bottom)

### 2026-04-17 — First crash, first heap dump

Two 6.4 GB `.heapsnapshot` files dropped automatically via `--heapsnapshot-near-heap-limit=2`.

Stream-parsed via `/tmp/analyze_nodes.py` (ijson-based, takes ~8 min per snapshot). Key retainer breakdown:

| Retainer | Count | Size | % of 4.3 GB |
|---|---|---|---|
| anonymous `closure` | 26.8M | 1.50 GB | **35%** |
| `Promise` | 26.7M | 1.28 GB | **30%** |
| `system / Context` | 13.4M | 750 MB | **17%** |
| `system / PromiseReaction` | 13.3M | 640 MB | **15%** |
| `RestateError: (599) Suspended invocation` | 239 | 294 KB | <0.1% |

**Diagnostic signature:** the 2:1:1:1 ratio of Promise : closure : Context : PromiseReaction is the fingerprint of pending `await` chains whose continuations never released. Each `await X` in V8 allocates 1 Promise + 1 closure + 1 Context + 1 PromiseReaction.

**Math:** 26.7M Promises ÷ 239 suspension errors ≈ **112K pending awaits retained per suspension**.

### 2026-04-17 — Session stream storage profile (`session-1a2a4034`)

For context on what one session looks like on disk (not the leak site, but adjacent):

- Segment file: 289,506 B (~283 KB)
- 74 events total, of which **14 are `MESSAGES_SNAPSHOT` totalling 269,414 B = 93.1% of stream volume**
- Each `MESSAGES_SNAPSHOT` re-serializes the full growing message array (1 → 10 msgs over a turn)
- Published on every `TOOL_CALL_END` / `STEP_FINISHED` in `apps/server/src/agent/lib/agent-loop.ts:114`

Not the heap leak, but a durable-stream inefficiency worth fixing once the heap issue is closed.

### 2026-04-18 — Second crash (post-fix), second heap dump

Two more 6.4 GB snapshots after Attempt #1 fix applied and deployed (see Attempts log).

Retainer breakdown **vs first crash**:

| metric | pre-fix | post-fix | change |
|---|---|---|---|
| Promise count | 26.7M | 26.7M | unchanged |
| closure count | 26.8M | 26.7M | unchanged |
| Context | 13.4M | 13.3M | unchanged |
| PromiseReaction | 13.3M | 13.2M | unchanged |
| **`RestateError(599)` retained** | **239** | **536** | **+2.2×** |

**Interpretation:**
- Same exact leak mechanism pre- and post-fix (same 2:1:1:1 ratio, same ~4 GB crash, same top retainers).
- The fix DID change one thing: more suspension errors are now surviving at crash time (239 → 536). This is *correctness* — previously they were being swallowed into tool-result payloads; now they propagate. Not a regression.
- **The retention site is NOT in `build-agent-tools.ts` catch blocks.** That was a correctness fix only.

### 2026-04-18 — Post-Attempt-#4 verification run

After applying the `@tanstack/ai` patch and restarting the server, two back-to-back test runs proved the fix:

**Run 1 — same 1+8 reproduction workload (previously crashed in 5–10 min):**
- Baseline after restart: `heapUsed = 71 MB`
- t+3 min: 106 MB peak, dropped to 94 MB (active GC)
- t+6 min: 59 MB (below baseline — full GC reclamation)
- No growth, no crash.

**Run 2 — 3× parallel sessions of a 10× heavier workload** (2 createSubagent calls × 8 top-level × 10 children × 20 tool calls × 3 sessions ≈ 14 400 tool invocations, ~240 concurrent grandchildren observed on disk):
- Heap plateau: **276–291 MB** for 20+ minutes of sustained activity
- Peak: **291 MB** (vs ~4 GB crash previously)
- RSS: 500–870 MB working set; OS reclaimed down to 500 MB once active work eased
- 177 subagent session streams active in any 5-min window, confirmed via base64-decoded stream names in `apps/server/data/streams/streams/`
- Pre-patch equivalent would have crashed in <5 min.

Verdict: `@tanstack/ai` patch is the fix. No secondary retention site appeared.

---

## Attempts log (append-only, newest at bottom)

> NOTE: entries below are in chronological order. Attempt #3 (SIGUSR2 handler) unblocked Attempt #4 (root cause). Read them in order: #1 → #2 → #3 → #4.

### Attempt #1 — Re-throw `RestateError` (not just `TerminalError`) in tool-wrapper catches

**Date:** 2026-04-18
**Hypothesis:** Two catch blocks in `apps/server/src/agent/lib/build-agent-tools.ts` only re-threw `TerminalError`. Restate's suspension signal is `RestateError(code=599)` which is NOT a `TerminalError` — so suspension was being converted into `{success: false, error: "Suspended invocation"}` tool results, preventing clean suspension.

**Diff:** Both `catch` blocks changed from:
```ts
if (error instanceof restate.TerminalError) { throw error; }
```
to:
```ts
if (error instanceof restate.RestateError) { throw error; }
```
Also added `logger.warn({ err, tool, callIndex }, "[leak-probe] ...")` before the swallow return, so any real tool error now logs a stack trace.

**Files touched:**
- `apps/server/src/agent/lib/build-agent-tools.ts` (import `logger`, two catch blocks updated, two `logger.warn` calls added)

**Result:** **PARTIAL — correctness win, leak unchanged.**
- No `[leak-probe]` warnings ever fired during reproduction → confirms these catches weren't the active retention site.
- Heap diff (see Evidence log above) shows identical leak signature pre/post → confirms fix didn't touch the leak mechanism.
- Keep the fix (it's correct) but continue investigating.

**Regressions introduced:** None observed. Fix is strictly more correct.

### Attempt #3 — Install `SIGUSR2` heap-snapshot handler

**Date:** 2026-04-18
**Hypothesis:** Crash-time snapshots (6.4 GB) are too big for Chrome DevTools to load, so we can't see the retainer tree. An on-demand snapshot captured mid-growth (~1.5 GB) will load in DevTools and expose which closure/await pins the Promise chain.

**Diff:** In `apps/server/src/index.ts`:
```ts
import v8 from "node:v8";
// ...
process.on("SIGUSR2", () => {
  const path = v8.writeHeapSnapshot();
  logger.info({ path }, "heap snapshot written");
});
```

**Result:** PENDING — handler installed. Awaiting repro run (1 parent + 2 subagents) and snapshot capture at `heapUsed_mb ≈ 1500`.

**Regressions:** None expected. No behavior change until `SIGUSR2` is sent.

**Note:** Temporary. Remove when investigation is closed.

**Follow-up (2026-04-18, same day):** Handler fired successfully. Captured `apps/server/Heap.20260418.143929.54940.0.001.heapsnapshot` (3.7 GB) at `heapUsed_mb = 2263`. Chrome loaded it with `--js-flags="--max-old-space-size=16384"`. See Attempt #4 for what the retainer tree revealed.

---

### Attempt #4 — Patch `@tanstack/ai` `executeWithEventPolling` (ROOT CAUSE)

**Date:** 2026-04-18
**Hypothesis (now confirmed):** The 26.7M retained Promises are accumulated PromiseReactions on a single long-lived `executionPromise` inside `@tanstack/ai`'s `executeWithEventPolling`. `Promise.race([executionWithFlag, sleep])` attaches a fresh reaction to `executionWithFlag` every 10 ms, and those reactions are never detached. When a tool's `ctx.run(...)` promise stays pending (because Restate suspended the invocation), the loop spins for minutes adding ~100 reactions/sec to one promise.

**Evidence path (Chrome DevTools retainer tree on the 3.7 GB snapshot):**
- Summary view, top retainers:
  - `system / Context ×7,646,043` → 2,432 MB (97%)
  - `Function ×15,367,459` → 2,417 MB
  - `Promise ×15,198,432` → 2,389 MB
  - `TimersList ×3` → 2,388 MB (Node.js event-loop timer wheel)
  - `Timeout ×241` → 2,388 MB
  - `executeWithEventPolling ×234` → 2,388 MB (AsyncGenerator, distance 17)
- Three rows at 2,388 MB ⇒ shared retention set.
- Retainer chain for one `executeWithEventPolling`: `AsyncGeneratorRequest → function executeWithEventPolling() → Context → PromiseReaction → Promise → … → _onTimeout → Timeout → _idlePrev/_idleNext chain → TimersList (GC root)`.
- Ratio Promise : closure : Context : PromiseReaction = 2 : 1 : 1 : 1 — exact fingerprint of each race iteration allocating 2 promises + 1 closure + 1 Context + 1 PromiseReaction.
- Math: 100 iter/sec × 15 min × 234 active calls ≈ 21M reactions — matches 26.7M retained Promises.

**Upstream status:** Bug is **unreported** and **present on `main`** of `TanStack/ai` (commit `c780bc1277`). Introduced by PR #293 ("Tools/custom events dispatch", merged 2026-02-20). Shipping version `0.10.2` is latest — no upgrade path. (Researched via subagent; see conversation log.)

**Diff (applied via `bun patch @tanstack/ai@0.10.2`, saved to `patches/@tanstack%2Fai@0.10.2.patch`):**

Before:
```js
const executionWithFlag = executionPromise.then((r) => { state.done = true; state.result = r; return r; });
while (!state.done) {
  await Promise.race([executionWithFlag, new Promise((resolve) => setTimeout(resolve, 10))]);
  while (pendingEvents.length > 0) yield pendingEvents.shift();
}
```

After:
```js
executionPromise.then(
  (r) => { state.done = true; state.result = r; },
  (e) => { state.done = true; state.errored = true; state.error = e; }
);
while (!state.done) {
  await new Promise((resolve) => setTimeout(resolve, 10));   // sleep-only; no re-race
  while (pendingEvents.length > 0) yield pendingEvents.shift();
}
if (state.errored) throw state.error;
```

Attach handlers to `executionPromise` ONCE, poll with a plain sleep. Error rejection still propagates.

**Files touched:**
- `node_modules/@tanstack/ai/dist/esm/activities/chat/tools/tool-calls.js` (patched, persisted via `bun patch`)
- `patches/@tanstack%2Fai@0.10.2.patch` (new)
- `package.json` (new `patchedDependencies` entry)
- `bun.lock` (lockfile updated)

**Result:** PENDING verification. Expected outcome: heap flat under the same 1+8 stress workload; no more 26.7M Promise accumulation; no OOM crash in 5–10 min window.

**Regressions:** Max extra latency on tool completion = 10 ms (same worst case as before, since the old race also woke up every 10 ms). No behavior change for pendingEvents yield cadence. Error propagation preserved via second `.then` callback.

**Follow-ups:**
- File upstream issue + PR on `TanStack/ai` with this retainer-tree evidence.
- Consider `@restatedev/restate-sdk` 1.12 → 1.13 bump (unrelated to this leak, just hygiene).

---

### Attempt #2 — Add `/debug/memory` probe endpoint

**Date:** 2026-04-18
**Hypothesis:** Need ongoing visibility into V8 heap vs RSS to distinguish real leaks from mmap noise (LMDB mmap was causing RSS swings of ±3 GB that looked like leaks but were just OS resident-set churn).

**Diff:** Added `fastify.get("/debug/memory", ...)` to `apps/server/src/index.ts` returning `heapUsed_mb / heapTotal_mb / rss_mb / external_mb / arrayBuffers_mb`.

**Result:** **Diagnostic win, not a fix.** Confirmed that on a fresh idle server, `heapUsed = 63 MB` while `rss = 230 MB` and `vsz = 466 GB` (LMDB mmap). Confirms RSS is untrustworthy as a leak signal.

**Regressions:** None.

**Note:** Endpoint is marked as temporary. Remove when investigation is closed.

---

## Current hypotheses (ranked by remaining plausibility)

**Confirmed root cause (Attempt #4):** `@tanstack/ai@0.10.2` `executeWithEventPolling` re-races a long-lived `executionPromise` against a 10 ms sleep, attaching a fresh PromiseReaction to that promise every iteration. With Restate-suspended tool calls, the loop spins for minutes per call → ~100 reactions/sec × N active calls → multi-GB retention.

Previous hypotheses, preserved for history:
1. ~~Restate SDK internal state machine retains Promise chains per invocation~~ — **DISPROVEN**. Retention was inside `@tanstack/ai`, not the SDK. Restate suspension merely leaves `executionPromise` pending, which is what the buggy loop grows reactions on.
2. ~~`tanstack-durable-chat.ts:26-51` async generator closure pinning across replay~~ — **DISPROVEN** by retainer tree. That generator is not the retention site.
3. ~~`@tanstack/ai` `StreamProcessor` or chat() internal await chain not releasing~~ — narrowed: the specific function is `executeWithEventPolling` in `activities/chat/tools/tool-calls.ts`, not `StreamProcessor`.
4. ~~Tool-wrapper catch blocks in `build-agent-tools.ts` swallowing 599~~ — **DISPROVEN by Attempt #1**.
5. ~~`MESSAGES_SNAPSHOT` accumulation in publisher buffer~~ — **DISPROVEN**. `publishSnapshot` awaits `publisher.flush()` on every call; buffer drains immediately.
6. ~~`agent-session.ts` finally block running journal ops during suspension~~ — **RULED SAFE** by audit. Finally-block journal ops are a supported Restate pattern.

---

## Planned next experiment

**Verify Attempt #4 patch holds the heap flat.**

Steps:
1. Restart the dev server (the patched `@tanstack/ai` is already in `node_modules` and pinned via `bun patch`).
2. Run the full 1+8 subagent stress workload (same prompt as before).
3. Poll `curl localhost:3000/debug/memory` for ~10 minutes. Expected: `heapUsed_mb` stays in the low hundreds, no unbounded growth.
4. (Optional) Take a SIGUSR2 snapshot after the run, load in DevTools, confirm `executeWithEventPolling ×N` row retains only its own closure (a few kB) with no chain of accumulated Promise reactions.

If heap grows again → there is a second retention site behind the first. Re-enter the retainer-tree approach on the new snapshot.

If heap stays flat →
- Remove temporary probes (`/debug/memory` endpoint and SIGUSR2 handler) from `apps/server/src/index.ts`.
- Remove the `[leak-probe]` logger.warn calls from `apps/server/src/agent/lib/build-agent-tools.ts` (or keep — they're cheap and correct now).
- File upstream issue + PR on `TanStack/ai` with the retainer-tree evidence.
- Close this issue.

---

## Open questions / things to verify

- [ ] Does Restate SDK 1.12.0 have known memory issues with long inactivity timeouts? Check changelog of 1.13+.
- [ ] Does `@tanstack/ai`'s `chat()` / `StreamProcessor` hold internal references that persist past the async iterator's completion?
- [ ] Would lowering `HANDLER_INACTIVITY_TIMEOUT` from 15 min → 2 min meaningfully reduce retention, even without a code fix?
- [ ] Are the 8 subagents all actually suspending, or does the parent hold them all in an `await Promise.all(...)` that never resolves under replay?

---

## Artifacts

- Heap snapshots (pre-fix): `apps/server/Heap.20260418.080416.40231.0.001.heapsnapshot`, `apps/server/Heap.20260418.080617.40231.0.002.heapsnapshot`
- Heap snapshots (post-Attempt #1, pre-root-cause): `apps/server/Heap.20260418.092706.25779.0.001.heapsnapshot`, `apps/server/Heap.20260418.092849.25779.0.002.heapsnapshot`
- Heap snapshot (SIGUSR2 mid-growth, used to find root cause): `apps/server/Heap.20260418.143929.54940.0.001.heapsnapshot` (3.7 GB — loads in Chrome with `--js-flags="--max-old-space-size=16384"`)
- Analysis scripts: `/tmp/analyze_heap.py` (strings-section stats), `/tmp/analyze_nodes.py` (nodes-section retainer totals)
- Parsed outputs: `/tmp/heap-nodes.txt` (pre-fix), `/tmp/heap-nodes-postfix.txt` (post-fix)
- Python venv with ijson: `/tmp/heapvenv/` (activate with `/tmp/heapvenv/bin/python`)
- Applied patch: `patches/@tanstack%2Fai@0.10.2.patch` (pinned in root `package.json` `patchedDependencies`)
