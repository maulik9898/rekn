# Issue 002 — Duplicate tool calls after first turn (StreamProcessor parser bug)

**Status:** MITIGATED (2026-04-18) — compaction disabled in the durable chat adapter. Upstream @tanstack/ai parser bug remains latent; if compaction is ever re-enabled it will resurface.
**Branch:** `poc/agent-orchestration`
**First observed:** 2026-04-18 in `session-6fbba6c7`
**Severity:** Same tool call re-executes on the next turn; K/V ends up with the same `toolCallId` on two assistant messages. Wastes tokens, pollutes history, confuses the UI.
**Impacted components:** `@tanstack/ai` `StreamProcessor` (upstream, `node_modules`), `apps/server/src/agent/lib/agent-loop.ts` (downstream effect via `getPendingToolCallsFromMessages`), `apps/server/src/agent/lib/tanstack-durable-chat.ts` (mitigation site)

---

## TL;DR — what worked

**Mitigation shipped:** removed the `compactEvents` call in `apps/server/src/agent/lib/tanstack-durable-chat.ts`. Two DO-NOT-REMOVE comments are in that file explaining why and pointing back at this issue.

**Why it works:** compaction from `@ag-ui/client` reorders events so `TOOL_CALL_START` lands before `TEXT_MESSAGE_START` in a single run. That reorder is what makes the processor create a synthetic `msg-*` id for the tool and then rename it on `TEXT_MESSAGE_START` — which leaves `toolCallToMessage` stale and silently drops the result-bearing `TOOL_CALL_END`. With compaction off, the raw OpenAI order is text-first, so no synthetic id is ever created and no rename runs.

**Validation:** four independent sessions with the same stress prompt — `f9041909`, `02898101`, `0c4767f5`, `5382a881` — all came back with 4/4 tool calls having `has_output=true` + sibling `tool-result` part and zero cross-message duplicate toolCallIds.

**Cost accepted:** ~3× more durable-stream writes per turn (every delta is its own chunk). Acceptable for the POC.

**Latent upstream bug (still OPEN):** `handleTextMessageStartEvent` in `@tanstack/ai@0.10.2`'s `processor.js:384-406` does not rewrite `toolCallToMessage` when it renames a synthetic id. The deterministic repro at `/tmp/repro-processor.mjs` still fires against the raw processor. If anyone re-enables compaction, or any other code path produces the TOOL-before-TEXT ordering, the drop reappears. Fix A (the 3-line `toolCallToMessage` walk) is the proper long-term fix — logged as a follow-up.

---

## Purpose of this document

This file is the **shared memory** for the duplicate-tool-calls investigation across agent sessions. Every agent (Claude, Codex, subagents, future sessions) that picks this up should:

1. Read the **Evidence log** and **Attempts log** before proposing anything.
2. Append a new entry to **Attempts log** for every hypothesis tested — include what was tried, the exact diff/commands, the observed result, and whether it helped / was neutral / caused regression.
3. Update **Current hypotheses** as evidence shifts.
4. Update **Status** if the issue is resolved or narrowed.
5. Never silently delete historical entries — they exist so we don't repeat failed attempts or lose context when the fix finally lands.

Keep entries concrete: file:line references, actual commands, actual output numbers.

---

## Problem statement

After the first turn of an agent session that mixes inline assistant text with tool calls in a single LLM run, the session's K/V history contains:

- An assistant message with a `tool-call` part whose `output` is `undefined` and **no sibling `tool-result` part**.
- On the *next* turn, the same `toolCallId` appears again on a fresh assistant message — with the output properly attached this time.

Net effect: the tool ran once on the server, but the K/V + UI show it twice, and the first occurrence is missing its result.

First seen in `session-6fbba6c7` — the UI displayed the exact same tool calls twice after the subagent came back with its response.

---

## Environment

- Node: v22.18.0
- `@tanstack/ai`: 0.10.2 (pinned in `apps/server/node_modules/.bun/@tanstack+ai@0.10.2+41678461d1af619c/`)
- `@ag-ui/client`: uses `compactEvents` in the OpenAI Responses adapter
- Model under test: `gpt-5.4-mini`
- Reproduction: deterministic at the processor layer (no network / LLM needed).

---

## Reproduction

### Deterministic unit-level repro (confirmed firing)

File: `/tmp/repro-processor.mjs`

Feeds this exact chunk sequence into a fresh `StreamProcessor`:

```
RUN_STARTED
TOOL_CALL_START    toolCallId=fc_TEST_DUP_ID
TOOL_CALL_ARGS     toolCallId=fc_TEST_DUP_ID
TOOL_CALL_END      toolCallId=fc_TEST_DUP_ID        (no result — streaming close)
TEXT_MESSAGE_START messageId=real-assistant-msg-id
TEXT_MESSAGE_CONTENT
TEXT_MESSAGE_END
RUN_FINISHED
TOOL_CALL_END      toolCallId=fc_TEST_DUP_ID result=<payload>   (result-bearing)
```

Run: `node /tmp/repro-processor.mjs`

**Expected:** assistant message has `tool-call` + `tool-result` parts.
**Actual:** assistant message has only `tool-call` (output=undefined); `tool-result` never attached. Prints `*** BUG REPRODUCED ***`.

This is the same chunk order that `@ag-ui/client`'s `compactEvents` produces when the OpenAI Responses stream interleaves text with tool-call args inside a single LLM run. Quote from the compaction docs: *"Any events that occur between a start/end pair are moved after that sequence so the streaming block remains contiguous."*

### End-to-end HTTP repro (scripts ready, blocked on server)

- `/tmp/e2e-repro.py` — driver; posts a prompt, polls `/AgentSession/<id>/getHistory` until stable, inspects K/V for tool-call-without-result-sibling and duplicate cross-message toolCallIds, and parses the stream log for `TOOL_CALL_START` before `TEXT_MESSAGE_START` ordering.
- Prompts:
  - `/tmp/prompt-A.txt` — control (no inline text expected, shouldn't fire)
  - `/tmp/prompt-B.txt` — refusal-forcing ("exactly 50 tool calls" with inline disclaimer — forces model to produce inline text + tool calls in the same run)
  - `/tmp/prompt-C.txt` — stress-test mirroring the shape of `session-6fbba6c7`
- Usage: `python3 /tmp/e2e-repro.py <label> <sessionId> /tmp/prompt-<label>.txt`
- Reports: `/tmp/e2e-report-<label>.json`
- Status: blocked — dev server on port 3000 was down at time of attempt (CLAUDE.md forbids starting it).

---

## Root cause (confirmed)

### Call chain

1. OpenAI Responses API emits `response.output_item.added` (function call) and `response.output_text.delta` interleaved within a **single LLM run**.
2. `@tanstack/ai-openai` adapter buffers the events and hands them to `@ag-ui/client` `compactEvents`.
3. `compactEvents` reorders the buffer so `TOOL_CALL_START` / `TOOL_CALL_ARGS` / `TOOL_CALL_END` come **before** `TEXT_MESSAGE_START` (per the compaction contract above).
4. Processor processes `TOOL_CALL_START` when there is no active assistant message → `handleToolCallStartEvent` creates a synthetic message id like `msg-<run>-<seq>`, and sets `toolCallToMessage[toolCallId] = "msg-<run>-<seq>"`.
5. `TEXT_MESSAGE_START` arrives with the **real** id `openai-<run>-<seq>`. `handleTextMessageStartEvent` at `processor.js:384-406` renames `messages[i].id`, moves `messageStates.get(pendingId)` to `messageStates.set(messageId, …)`, and swaps `activeMessageIds` — **but never updates `toolCallToMessage`.**
6. Tool executes on server, durable-stream layer eventually emits a result-bearing `TOOL_CALL_END` for the same `toolCallId`.
7. `handleToolCallEndEvent` at `processor.js:613` does `const messageId = this.toolCallToMessage.get(chunk.toolCallId)` → gets the stale synthetic `msg-<run>-<seq>`. Then `this.getMessageState(messageId)` returns `undefined` (state was moved to the real id). **Early return at line 617. Result is silently dropped.**
8. K/V snapshot from the client is committed with a `tool-call` part lacking its `tool-result` sibling.
9. On the next turn, `agent-loop.ts` calls `chat()` which calls `StreamProcessor#getPendingToolCallsFromMessages` (`chat/index.js:681-710`). That function flags any assistant `tool_calls` entry without a matching `role:"tool"` message as **pending** — so it re-executes.
10. The re-execution reuses the **same** `toolCallId`, producing a fresh assistant message with the same id. `updateToolCallWithOutput` iterates **all** messages and back-populates output onto the orphan AND the new message (explains why the first occurrence sometimes looks populated on re-inspection). `updateToolResultPart` only attaches a `tool-result` part on the new message.

### Key code locations (upstream `@tanstack/ai` 0.10.2)

- `node_modules/.bun/@tanstack+ai@0.10.2+41678461d1af619c/node_modules/@tanstack/ai/dist/esm/activities/chat/stream/processor.js`
  - `handleTextMessageStartEvent` lines 384–406 — the missing `toolCallToMessage` rewrite.
  - `handleToolCallStartEvent` — sets `toolCallToMessage` at line 541.
  - `handleToolCallEndEvent` — line 613, early return at 617.
  - Clears of `toolCallToMessage` at lines 203 and 991 only (both reset-adjacent).
- `node_modules/.bun/@tanstack+ai@0.10.2+41678461d1af619c/node_modules/@tanstack/ai/dist/esm/activities/chat/index.js`
  - `getPendingToolCallsFromMessages` lines 681–710 — the re-execution trigger on the next turn.

---

## Why a fresh session sometimes doesn't reproduce

`gpt-5.4-mini` non-deterministically decides whether to split turn 1 into one run (text interleaved with tool calls) or two runs (tool calls in run 1, text in run 2). When the model splits into two runs there is no rename during an active tool-call span, so step 5 above never happens. This is why we saw the bug clearly in `session-6fbba6c7` but not on every replay — **the chunk ordering is model-dependent**.

---

## Evidence log (append-only, newest at bottom)

### 2026-04-18 — First spotted in `session-6fbba6c7`

User reported: *"after first subagents reponse back it had the same tool clals again in UI why is this issue"*.

K/V inspection via `/AgentSession/<id>/getHistory` on the Restate ingress:
- Same full `toolCallId` (`fc_07a2a2931bc4c17b0169e300167d3c8191b998042ca4a2876a`) appears as a `tool-call` part on **two** assistant messages (msg2 and msg5).
- msg2's `tool-call` had `output` populated but **no `tool-result` sibling part**.
- msg5 had both `tool-call` (with output) and a `tool-result` part.

### 2026-04-18 — Earlier session `session-repro-1776493329` was a red herring

Initial scan truncated `toolCallId` to 30 chars and looked like duplicates. Full-id check showed the ids actually diverged in the middle. That session did NOT exhibit the bug. Lesson for future agents: **always inspect full `toolCallId` — never truncate during diagnosis.**

### 2026-04-18 — Deterministic unit-level confirmation

`/tmp/repro-processor.mjs` drives the `StreamProcessor` directly with the suspected chunk order. Result:

```
assistant message id: openai-<run>-<seq>
tool-call present:    true (id=fc_TEST_DUP_ID, has_output=false)
tool-result present:  false
*** BUG REPRODUCED ***
```

No LLM, no HTTP — pure parser bug. This elevates the diagnosis from "likely" to **confirmed**.

### 2026-04-18 — `compactEvents` behaviour confirmed from ag-ui docs

Quote: *"Any events that occur between a start/end pair are moved after that sequence so the streaming block remains contiguous."* This is the mechanism that forces `TOOL_CALL_*` in front of `TEXT_MESSAGE_START` in step 3 of the call chain.

### 2026-04-18 — E2E HTTP tests prepared but blocked

Driver (`/tmp/e2e-repro.py`), prompts (`/tmp/prompt-{A,B,C}.txt`), and report paths (`/tmp/e2e-report-{A,B,C}.json`) are all staged. Blocker: dev server on `localhost:3000` was down; CLAUDE.md forbids starting dev servers. Resume once server is running.

### 2026-04-18 — Live in-UI reproduction: `session-62d55de9`

User reproduced the bug in the browser with the "narrate-each-tool" prompt. UI screenshot showed three tool cards stuck on `RUNNING` (execute_typescript, getWeather, unitConvert) while the final assistant text said all four tools had returned results ("Tokyo time is ..., weather sunny at 24°C, d20 rolled 1, 100 km = 62.137 miles"). Only `rollDice` displayed as completed.

**K/V inspection (`/AgentSession/session-62d55de9/getHistory`):**

| tool name          | message id              | has_output | tool-result sibling |
|--------------------|-------------------------|------------|---------------------|
| execute_typescript | openai-…-lw9aa3         | false      | ❌ missing          |
| getWeather         | openai-…-gt2t54         | false      | ❌ missing          |
| rollDice           | **msg-…-emvrfe**        | true       | ✅ present          |
| unitConvert        | openai-…-uz7vat         | false      | ❌ missing          |

Note the pattern: the *only* successful tool is on a `msg-*` synthetic id (never renamed). Every failed tool is on an `openai-*` id (was renamed by a following `TEXT_MESSAGE_START`).

**Stream log inspection** (`data/streams/streams/L3Nlc3Npb25zL3Nlc3Npb24tNjJkNTVkZTk~mo43z6nm~eb081506/segment_00000.log`) shows the chunk order per tool:

| Tool               | TOOL_CALL_START → close END | TEXT_MESSAGE_START in between? | Result-bearing TOOL_CALL_END arrives | Result attached |
|--------------------|-----------------------------|-------------------------------|--------------------------------------|-----------------|
| execute_typescript | yes                         | **yes** (openai-…-lw9aa3)     | yes (has_result=True)                | no (dropped)    |
| getWeather         | yes                         | **yes** (openai-…-gt2t54)     | yes                                  | no (dropped)    |
| rollDice           | yes                         | **no**                        | yes                                  | yes ✅          |
| unitConvert        | yes                         | **yes** (openai-…-uz7vat)     | yes                                  | no (dropped)    |

**Exact diagnostic rule:** the bug fires for tool T iff a `TEXT_MESSAGE_START` with a new `messageId` is processed between T's streaming-close `TOOL_CALL_END` (no result) and T's result-bearing `TOOL_CALL_END`. This matches the processor bug 1:1 — the interleaved `TEXT_MESSAGE_START` triggers a rename of the synthetic `msg-*` id to `openai-*`, but `toolCallToMessage[T]` still points at the stale `msg-*`, so `handleToolCallEndEvent` can't find the message state and silently drops the result.

**Key negative finding:** the stale-`toolCallId` cross-message duplicate seen in `session-6fbba6c7` did NOT reproduce in `session-62d55de9` — because the user didn't send a second turn. The cross-turn re-execution is a downstream consequence of step 9 in the call chain and only surfaces on the next user message (when `chat()` scans pending tool calls). Both symptoms share the same upstream cause.

**Artifacts preserved:**
- Full history JSON: `/tmp/session-62d55de9-history.json`
- UI screenshot captured in conversation transcript
- Analysis script output inline above

---

## Attempts log (append-only, newest at bottom)

### 2026-04-18 — Disable `compactEvents` in the durable chat adapter

**Hypothesis:** compaction's reordering of events (per ag-ui docs it moves events between start/end pairs) is what produces the chunk order (`TOOL_CALL_START` before `TEXT_MESSAGE_START`) that triggers the processor's synthetic-id rename path. Raw order straight from the OpenAI adapter may be text-first, avoiding the rename.

**Change:** `apps/server/src/agent/lib/tanstack-durable-chat.ts`:
- Commented out `import { compactEvents } from "@ag-ui/client"`.
- Replaced `const compacted = compactEvents(chunks as never) as unknown as StreamChunk[]; for (const c of compacted) yield c;` with a direct `for (const c of chunks) yield c;`.

**Result:**
- Reproduced same narrate-each-tool prompt in `session-f9041909` (server restarted after edit).
- K/V: all 4 tool calls (`execute_typescript`, `getWeather`, `rollDice`, `unitConvert`) now carry `has_output=true` AND a sibling `tool-result` part. BUG NOT REPRODUCED.
- Stream log confirms raw order from OpenAI adapter is `TEXT_MESSAGE_START → TEXT_MESSAGE_CONTENT × N → TOOL_CALL_START → TOOL_CALL_ARGS × N → TOOL_CALL_END → TEXT_MESSAGE_END`. Because the message is created with its real `openai-*` id up front, `TOOL_CALL_START` populates `toolCallToMessage` directly to the real id. No synthetic `msg-*` is ever created, no rename runs, and the result-bearing `TOOL_CALL_END` finds the message state intact.
- Side effect: stream log chunk count ~3.5× larger (`session-f9041909` = 181 chunks for the same prompt that produced ~53 chunks in `session-62d55de9` with compaction on). Every text/args delta is now its own stream write. Acceptable for POC, not free.
- Deterministic repro (`/tmp/repro-processor.mjs`) still fails — that test feeds the *compacted* chunk order directly into the processor, so the upstream parser bug is unaffected. This confirms compaction is the reorder trigger, not the bug itself.

**Verdict:** helped — bug resolved end-to-end in current stack without touching `@tanstack/ai`.

**Second confirmation run — `session-02898101`:**
- Same prompt, different session, same compaction-disabled build. 4/4 tool-call parts have `has_output=true` AND sibling `tool-result`, zero cross-message duplicate `toolCallId`s. Matches `session-f9041909` exactly. Two independent clean runs → fix validated.

**Notes:**
- My earlier theoretical claim that "compaction didn't cause `session-62d55de9` because its raw order was already tool-first" was **wrong**. The raw order is text-first; compaction is what produces the tool-first order we saw. Correction noted for future-me.
- The upstream parser bug is still latent — any other code path that produces the TOOL-before-TEXT ordering would trigger it. Recommend keeping Fix A (processor patch) as a follow-up even if we ship with compaction off.
- Revert is a two-line edit: uncomment the import and restore the `compactEvents(…)` call.

### Template for future attempts

### Template for future attempts

```
### YYYY-MM-DD — <short title>

**Hypothesis:** <what you thought>
**Change:** <file:line references + diff or command>
**Result:**
  - Deterministic repro (/tmp/repro-processor.mjs): BUG REPRODUCED | NOT REPRODUCED
  - E2E repro (if server up): <results>
  - Other sessions still work: yes | no — <details>
**Verdict:** helped | neutral | regression
**Notes:** <anything surprising>
```

---

## Current hypotheses (ranked)

1. **(Primary — confirmed)** `handleTextMessageStartEvent` at `processor.js:384–406` must rewrite `toolCallToMessage` entries when renaming a synthetic `msg-*` id to the model-provided id.
2. **(Secondary — server-side defense)** Even after patching the processor, we want `agent-loop.ts` to reconcile the K/V after each `chat()` call: every `tool-call` part must have a sibling `tool-result` part or be reconstructed from the streamed result. This guards us against future upstream processor regressions.
3. **(Tertiary — observability)** Emit a warn log inside `handleToolCallEndEvent` when `messageId` resolves but `msgState` is missing. Silent drops here are what made the original bug hard to see.

---

## Proposed fixes (not yet applied)

### Fix A — Patch upstream (preferred long-term; needs either a fork or a monkey-patch)

At `processor.js` line ~400, inside the `pendingId !== messageId` branch, walk `this.toolCallToMessage`:

```js
for (const [toolId, owningMsgId] of this.toolCallToMessage) {
  if (owningMsgId === pendingId) {
    this.toolCallToMessage.set(toolId, messageId);
  }
}
```

Verification:
- Deterministic repro at `/tmp/repro-processor.mjs` must print `BUG NOT REPRODUCED`.
- Assistant message must carry both `tool-call` (with `output`) AND a `tool-result` sibling part.
- No existing sessions regress (spot-check `session-6fbba6c7` replay).

### Fix B — Server-side reconcile in `agent-loop.ts`

After `chat()` returns, iterate the final message list; for every assistant `tool-call` part that lacks a sibling `tool-result`, synthesize one from the tool-execution return value the server already has (Restate journal or invocation response).

This is belt-and-suspenders — layer on top of Fix A.

### Fix C — DO NOT just strip pending tool calls

Tempting: "if `getPendingToolCallsFromMessages` returns something, drop it instead of re-executing." This is wrong because:
- It masks the underlying parser bug.
- It breaks legitimate pending-tool re-execution on crash-recovery.

---

## Files to inspect / touch when resolving

| Path | Role |
|---|---|
| `node_modules/.bun/@tanstack+ai@0.10.2+41678461d1af619c/node_modules/@tanstack/ai/dist/esm/activities/chat/stream/processor.js` | The buggy state machine — lines 384–406 (rename), 541 (set), 613–617 (early return) |
| `node_modules/.bun/@tanstack+ai@0.10.2+41678461d1af619c/node_modules/@tanstack/ai/dist/esm/activities/chat/index.js` | `getPendingToolCallsFromMessages` at 681–710 — the downstream re-execution trigger |
| `apps/server/src/agent/lib/agent-loop.ts` | Where Fix B lives |
| `/tmp/repro-processor.mjs` | Deterministic regression test — keep passing after any change |
| `/tmp/e2e-repro.py` + `/tmp/prompt-{A,B,C}.txt` | HTTP-level regression harness (requires dev server) |

---

## Related

- `docs/ARCHITECTURE.md` — session lifecycle / streaming
- ag-ui compaction docs: https://docs.ag-ui.com/sdk/js/client/compaction
- Upstream `@tanstack/ai` repo (if we need to file an issue): check `apps/web/node_modules/.bun/@tanstack+ai*` package.json for the source URL.
