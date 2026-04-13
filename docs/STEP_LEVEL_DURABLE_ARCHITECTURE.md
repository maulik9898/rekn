# Step-Level Durable Agent Architecture

## Overview

This document describes the validated architecture for running AI agents with **step-level durability** using TanStack AI's agent loop + Restate's durable execution + Durable Streams for client delivery.

**Core principle**: TanStack AI owns the agent loop (iterations, stop strategies, approval flow). Restate owns durability (every LLM call and every tool execution individually journaled). Durable Streams own delivery (AG-UI events to clients via SSE). Each layer does one thing.

**Status**: Validated via deep source-code analysis of TanStack AI (`TextEngine.run()`, `executeToolCalls()`, `ToolCallManager`, middleware system, adapter interface), Restate SDK (journal mechanics, WASM VM `sys_run`, `PromisesExecutor`), Durable Streams (`durableStreamConnection`, `toDurableChatSessionResponse`, `materializeSnapshotFromDurableStream`, producer idempotency protocol), and AG-UI protocol (all event types). The public Durable Streams TanStack AI docs validate the HTTP-route integration pattern, but Restate needs a stricter writer because crash replay can re-append the same chunks.

---

## Architecture Diagram

```
┌──────────────────────────────────────────────────────────────┐
│  Restate Virtual Object Handler (AgentSession.message)       │
│                                                              │
│  ┌────────────────────────────────────────────────────────┐  │
│  │  TanStack AI  chat()  →  TextEngine.run()              │  │
│  │                                                        │  │
│  │  processText phase:                                    │  │
│  │    adapter.chatStream(options)                          │  │
│  │       ↓                                                │  │
│  │    INJECTION 1: Durable Adapter Wrapper                │  │
│  │       ctx.run("llm:N") → buffer all AG-UI chunks       │  │
│  │       On replay → return cached chunks (no LLM call)   │  │
│  │                                                        │  │
│  │  executeToolCalls phase (sequential for-of loop):      │  │
│  │    for each tool call:                                 │  │
│  │       ↓                                                │  │
│  │    INJECTION 2: onBeforeToolCall middleware             │  │
│  │       ctx.run("tool:name:id") → execute tool           │  │
│  │       return { type: 'skip', result }                  │  │
│  │       SDK never calls tool.execute()                   │  │
│  │                                                        │  │
│  │  shouldContinue() → agentLoopStrategy check            │  │
│  │    (iterationCount, messages, finishReason              │  │
│  │     — all derived from journaled data → DETERMINISTIC) │  │
│  └────────────────────────────────────────────────────────┘  │
│                         ↓                                    │
│  for await (chunk of chatStream) {                           │
│    append native AG-UI chunk with producer idempotency        │
│  }                                                           │
│                         ↓                                    │
│  Publish MESSAGES_SNAPSHOT → save to Restate K/V state       │
└──────────────────────────────────────────────────────────────┘
         ↓ SSE                              ↑ POST
┌──────────────────┐              ┌──────────────────┐
│  Durable Stream   │              │  Fastify API     │
│  (per agent)      │              │  /api/agents/:id │
└────────┬─────────┘              └──────────────────┘
         ↓ SSE (offset-based)
┌──────────────────────────────────────────────────────┐
│  Client: TanStack AI useChat + durableStreamConnection│
│                                                      │
│  const connection = durableStreamConnection({        │
│    sendUrl: `/api/agents/${id}/message`,              │
│    readUrl: `/api/agents/${id}/stream`,               │
│  });                                                 │
│  const { messages, sendMessage } = useChat({         │
│    connection, live: true                            │
│  });                                                 │
└──────────────────────────────────────────────────────┘
```

---

## Two Injection Points

### Injection 1: Durable Adapter Wrapper (LLM calls)

Wraps `anthropicText()` adapter's `chatStream()` to buffer inside `ctx.run()`.

**Source**: `TextEngine.streamModelResponse()` calls `this.adapter.chatStream(options)` at `index.ts:527`. The adapter returns `AsyncIterable<StreamChunk>`. TextEngine consumes it with `for await`.

**Mechanism**: Our wrapper returns an async generator that calls `ctx.run()` inside. The entire LLM response (all AG-UI chunks) is buffered and journaled as one entry. On replay, cached chunks are yielded without re-calling the LLM.

**Validated**:
- `TextAdapter` is a plain interface — spreading + overriding `chatStream` works (`adapter.ts:77`)
- TextEngine accepts any `AsyncIterable<StreamChunk>` — buffered generator is fine (`test-utils.ts:106`)
- ctx.run() inside async generator is safe — no call-stack sensitivity, purely closure-based (`context_impl.js:147`)
- Restate journal is POSITIONAL (handle-based), not name-based — names are observability only (`sdk_shared_core_wasm_bindings.d.ts:352`)
- StreamChunk from Anthropic adapter is plain JSON — no SuperJson needed (all strings/numbers/nulls)
- Typical payload: ~20-40KB per LLM turn — well within Restate's 32MB limit

### Injection 2: `onBeforeToolCall` Middleware (tool execution)

Intercepts every tool call, executes in `ctx.run()`, returns `{ type: 'skip', result }`.

**Source**: `executeToolCalls()` at `tool-calls.ts:491` iterates tool calls sequentially (`for...of` loop). For each, `applyBeforeToolCallDecision()` at `tool-calls.ts:336` calls the middleware. When skip is returned, result is pushed to results array, `executeServerTool()` is never called.

**Validated**:
- `onBeforeToolCall` is async — returns `Promise<BeforeToolCallDecision>` (`middleware/types.ts:358`)
- No timeout on middleware hooks — will wait indefinitely for ctx.run() (`compose.ts:195`)
- Skip result properly feeds into AG-UI events (`TOOL_CALL_END`) AND messages for next LLM turn (`buildToolResultChunks()` at `index.ts:1097`)
- Tool calls are sequential — `for...of` loop, no `Promise.all` (`tool-calls.ts:519`)
- Hook context provides: `toolCallId`, `toolName`, parsed `args`, full `ToolCall` object (`middleware/types.ts:123`)
- No double-stringify — `safeJsonParse` guard handles string results correctly
- `onAfterToolCall` still fires for telemetry (with `duration: 0`)

---

## Journal Replay Determinism

**Validated**: The sequence of `ctx.run()` calls is deterministic on replay.

**Proof**:
1. `ctx.run("llm:0")` → returns cached LLM chunks → same tool calls extracted (sequential)
2. Tool calls iterated in insertion order (Map.values() is FIFO in JS) → same `ctx.run` registration order
3. `ctx.run("tool:A:tc_1")` → returns cached result → same result fed to messages
4. `shouldContinue()` checks `iterationCount` + `messages` + `finishReason` — all derived from journaled data
5. `ctx.run("llm:1")` → second iteration, same position in journal

**Non-deterministic elements that DON'T affect replay**:
- `createId()` uses `Date.now()`/`Math.random()` for `requestId`, `streamId`, `messageId` — affects event metadata only, NOT loop control
- `toolCallId` comes from the LLM response (journaled), not from `createId()`
- TanStack's public tool architecture docs describe parallel tool execution, but the validated TypeScript source currently executes server tools sequentially with a `for...of` loop and `yield* executeServerTool(...)`. Do not rely on the public-doc parallel behavior for Restate replay. If upstream changes to true parallel server tools, add a deterministic registration layer that precomputes ordered tool call IDs and registers `ctx.run("tool:<index>:<toolCallId>")` in that order before awaiting results.

---

## AG-UI Event Publishing Strategy

### During a turn (live events)

Each AG-UI chunk from `chat()` is published to the durable stream as-is. Events arrive in AG-UI order:

```
RUN_STARTED → STEP_STARTED → TEXT_MESSAGE_START → TEXT_MESSAGE_CONTENT* 
→ TEXT_MESSAGE_END → TOOL_CALL_START → TOOL_CALL_ARGS → TOOL_CALL_END 
→ TOOL_CALL_RESULT → ... (next iteration) → RUN_FINISHED
```

Since the adapter buffers entire LLM responses, chunks arrive in bursts (not token-by-token). The client sees complete text blocks appear after each LLM call.

### Compaction before persistence

Because all chunks for a step arrive as one burst (buffered in `ctx.run()`), the raw event sequence is unnecessarily verbose for storage. AG-UI provides `compactEvents()` from `@ag-ui/client` which merges streaming sequences while preserving semantics:

- `TEXT_MESSAGE_START` → `TEXT_MESSAGE_CONTENT*` → `TEXT_MESSAGE_END` → one merged content event per message
- `TOOL_CALL_START` → `TOOL_CALL_ARGS*` → `TOOL_CALL_END` → one merged args event per tool call
- Interleaved events reordered to keep start/end pairs contiguous
- All other event types (state, custom, lifecycle) pass through unchanged

This reduces ~30-50 raw events to ~10-15 compacted events per turn without losing AG-UI structure. Apply it to the buffered chunk array before writing to the durable stream:

```typescript
import { compactEvents } from "@ag-ui/client";

// After chat() completes (all chunks buffered from ctx.run):
const compacted = compactEvents(chunks);
for (const chunk of compacted) {
  await appendChunk(chunk);
}
```

Note: `compactEvents` does not generate `MESSAGES_SNAPSHOT` events. The turn-end snapshot is still required separately for correct catch-up behavior.

### At turn end (snapshot)

Publish a `MESSAGES_SNAPSHOT` event containing the full `UIMessage[]` conversation. This acts as a compaction point — reconnecting clients get the complete state from the latest snapshot.

**Why this matters**: `durableStreamConnection`'s `applyChunksToMessages()` only handles `TEXT_MESSAGE_*` and `MESSAGES_SNAPSHOT` during catch-up. Tool call events are skipped. The snapshot ensures catch-up clients see tool calls too.

### Lifecycle events

Prefer the lifecycle chunks emitted by TanStack AI (`RUN_STARTED`, `STEP_STARTED`, `RUN_FINISHED`) instead of publishing duplicate standard events by hand. Duplicating `RUN_STARTED` before `chat()` makes the stream less native and can confuse processors that expect a single run boundary.

The downside of the durable adapter wrapper is that LLM chunks are buffered inside `ctx.run()`, so `RUN_STARTED` may not reach the client until the model step completes. If immediate "accepted" feedback is required, publish a deliberate AG-UI `CUSTOM` event such as `turn_received` before the blocking model `ctx.run()`. Treat this as a product event, not a replacement for TanStack's standard lifecycle events.

Never use background fire-and-forget writes from a Restate handler. Every durable stream write must either be awaited directly or be flushed before handler completion, and every replayable write must use producer idempotency.

### Stream lifecycle

**DO NOT close** the durable stream after a turn. One stream per agent — turns append. Only close on agent lifecycle completion (CLEANUP state).

---

## Required Fixes (from validation)

### Fix 1: Try/catch in `onBeforeToolCall`

Unhandled errors from `ctx.run()` propagate through `applyBeforeToolCallDecision()` (no try/catch) up to `TextEngine.run()` where non-`MiddlewareAbortError` errors crash the entire stream.

```typescript
onBeforeToolCall: async (mwCtx, hookCtx) => {
  try {
    const result = await restateCtx.run(
      `tool:${hookCtx.toolName}:${hookCtx.toolCallId}`,
      () => executeToolByName(hookCtx.toolName, hookCtx.args)
    );
    return { type: 'skip', result };
  } catch (error) {
    // Feed error back to LLM as tool error (not crash the stream)
    return { type: 'skip', result: { error: error instanceof Error ? error.message : String(error) } };
  }
}
```

For terminal errors that should stop the agent, use `{ type: 'abort', reason }` instead.

### Fix 2: Restate-safe native chunk writer

Use `@durable-streams/tanstack-ai-transport`, but do not call `toDurableChatSessionResponse()` unchanged inside a Restate Virtual Object handler.

What fits:

- `durableStreamConnection()` on the client. It is the right adapter for `useChat({ connection, live: true })`.
- `toMessageEchoChunks()` for converting submitted `UIMessage` values into native AG-UI text chunks.
- `sanitizeChunkForStorage()` for stripping redundant `content` from `TEXT_MESSAGE_CONTENT` while keeping `delta`. This is compatible with the durable transport frontend.
- `materializeSnapshotFromDurableStream()` for one-shot history materialization when a route loader or SSR path wants stream-derived state.

What does not fit unchanged:

- `toDurableChatSessionResponse()` returns an HTTP `Response`; a Restate handler returns to the Restate runtime, not directly to the browser.
- Its default `mode: "immediate"` writes assistant chunks in the background. That is fine for normal HTTP/worker routes with `waitUntil`, but unsafe in Restate because the background task can escape the invocation's durable lifecycle.
- Its helper path uses `appendSanitizedChunksToStream()` and `pipeSanitizedChunksToStream()`, which call raw `stream.append()`. In the validated local client source, `DurableStream.append()` sends `Stream-Seq` but does not emit `Producer-Id`, `Producer-Epoch`, or `Producer-Seq`, even though those fields exist in the type. Crash replay would append duplicate chunks.

Restate writer shape, most explicit form:

```typescript
let producerSeq = 0;

async function appendNativeChunk(chunk: StreamChunk) {
  const body = JSON.stringify(sanitizeChunkForStorage(chunk));
  const response = await fetch(streamWriteUrl, {
    method: "POST",
    headers: {
      ...authHeaders,
      "content-type": "application/json",
      "Producer-Id": sessionId,
      "Producer-Epoch": String(turnEpoch),
      "Producer-Seq": String(producerSeq++),
    },
    body: `[${body}]`,
  });

  if (!response.ok && response.status !== 204) {
    throw new Error(`durable stream append failed: ${response.status}`);
  }
}

for (const chunk of toMessageEchoChunks(latestUserMessage)) {
  await appendNativeChunk(chunk);
}

for await (const chunk of chat({ adapter: durableAdapter, messages, tools })) {
  await appendNativeChunk(chunk);
}
```

This keeps the wire data native to TanStack/AG-UI while making the write path replay-safe for Restate. If the durable transport package later exposes producer-aware append helpers, replace this local writer with those helpers and keep the same producer tuple semantics.

The generic TypeScript client docs recommend `IdempotentProducer` for exactly-once writes. That can also work inside Restate, but only with deterministic settings:

```typescript
const stream = new DurableStream({
  url: streamWriteUrl,
  headers: authHeaders,
  contentType: "application/json",
});

const producer = new IdempotentProducer(stream, sessionId, {
  epoch: turnEpoch,
  autoClaim: false,
  maxInFlight: 1,
  lingerMs: 0,
});

async function appendNativeChunk(chunk: StreamChunk) {
  producer.append(JSON.stringify(sanitizeChunkForStorage(chunk)));
  await producer.flush();
}
```

Rules for the producer variant:

- Use a fixed `epoch` from Restate state. Do not use `autoClaim`, because silently claiming a newer epoch during replay can fence off the original turn instead of deduping it.
- Keep `maxInFlight: 1` and flush after each chunk, or otherwise prove batch boundaries are deterministic. `IdempotentProducer` sequences batches, not logical chunks; non-deterministic batching would make replay dedupe the wrong payload.
- Call `flush()` or `detach()` before the Restate handler returns. Do not call `close()` after a turn because the stream is long-lived.

### Fix 3: Producer idempotency headers

On crash recovery, Restate replays the handler. AG-UI events from journaled steps are re-published to the durable stream. Without producer idempotency, this creates duplicates.

**Headers**: `Producer-Id` (sessionId), `Producer-Epoch` (turn counter from `ctx.get/set`), `Producer-Seq` (monotonic counter per event).

**Dedup logic** (verified from durable streams source): `seq <= state.lastSeq` for same epoch → `204 No Content` (duplicate, not re-written). Events 0-5 published before crash → replay publishes 0-5 again (deduped) + 6-10 fresh (accepted).

**Epoch scoping**: Do NOT increment epoch on crash recovery (same turn, same events). Increment only at turn start. `ctx.get("epoch")` returns the committed value from the previous turn (current turn's `ctx.set` only commits on handler completion).

---

## Crash Recovery Scenarios

### Scenario 1: Crash during LLM call

`ctx.run("llm:0")` incomplete → Restate replays → LLM called fresh (may differ, acceptable — first step, nothing depends on it). Producer idempotency fences partial events from first attempt.

### Scenario 2: Crash during tool execution

`ctx.run("llm:0")` from journal → `ctx.run("tool:X:tc_1")` re-executes fresh. LLM response is deterministic (from journal), same tool calls. Tool result may differ (external API) — acceptable, tool execution was never committed.

### Scenario 3: Crash between tool and next LLM call

`ctx.run("llm:0")` from journal → `ctx.run("tool:X:tc_1")` from journal → `ctx.run("llm:1")` fresh. All prior steps replay deterministically. New LLM call with correct context.

### Scenario 4: Crash during event publishing

LLM response journaled. Events 0-5 published, crash. On replay: events 0-5 re-published (deduped by producer idempotency). Events 6-N published fresh.

### Scenario 5: Cross-turn crash

Turn 1 completed (separate journal). Turn 2 crashes. Only Turn 2's journal replayed. Turn 1's state committed in K/V store. No cross-turn journal collision (scoped per invocation).

---

## Technology Stack

| Layer | Package | Role |
|-------|---------|------|
| LLM calls (server) | `@tanstack/ai` + `@tanstack/ai-anthropic` | `anthropicText()` adapter, `chat()` agent loop, `toolDefinition()` |
| Durability (server) | `@restatedev/restate-sdk` | `ctx.run()` per step, Virtual Object per session, K/V state |
| Stream delivery | `@durable-streams/client` | Append-only streams, `DurableStream`, optional `IdempotentProducer`, SSE |
| Stream server (dev/test) | `@durable-streams/server` | Local `DurableStreamTestServer` with in-memory storage |
| Client hooks | `@tanstack/ai-react` | `useChat({ connection, live: true })` |
| Client transport | `@durable-streams/tanstack-ai-transport` | `durableStreamConnection()` → `SubscribeConnectionAdapter` |
| Wire protocol | AG-UI | Standard event types for agent-user interaction |

### Durable Stream server target

Use the local Node reference server for development and validation:

```typescript
import { DurableStreamTestServer } from "@durable-streams/server";

const server = new DurableStreamTestServer({
  port: 4437,
  host: "127.0.0.1",
});

await server.start();
```

Omit `dataDir` to use the default in-memory store. This is the right target for local prototyping and deterministic architecture validation. Do not hardcode an Electric Cloud stream URL into the app. Keep the durable stream base URL configurable, with local dev pointing to `http://127.0.0.1:4437`; use Caddy/Electric Cloud only as production deployment options.

### What replaces what

| Old (current POC) | New |
|---|---|
| Vercel AI SDK `streamText` + `wrapLanguageModel` | TanStack AI `chat()` with durable adapter |
| `durableStreamCalls` middleware (custom wrapStream) | Durable adapter wrapper (buffer in ctx.run) |
| `runtime.runEffect` on tools | `onBeforeToolCall` middleware → `ctx.run()` → `{ type: 'skip', result }` |
| Custom `use-agent-session.ts` (240 lines) | `useChat` + `durableStreamConnection` (~10 lines) |
| Custom `materializeRows` / `buildStreamingMessage` | TanStack AI `StreamProcessor` (built-in) |
| `AgentSessionStoredChunk` custom types | AG-UI `StreamChunk` standard types |
| Manual stream proxy with CORS | Standard SSE proxy (unchanged) |

---

## Client Integration Details

### `durableStreamConnection` behavior

- **`subscribe()`**: Opens durable stream, reads catch-up data, emits `MESSAGES_SNAPSHOT` when up-to-date, then yields individual live chunks
- **`send()`**: POSTs `{ messages: UIMessage[], data }` — full conversation history per request
- **Offset tracking**: Automatic. `state.offset` updated after each batch. Reconnection resumes from last offset.
- **Format**: Raw `StreamChunk` JSON objects. `TanStackChunk` is typed as `any` — no envelope.

### `useChat` integration

```tsx
const connection = durableStreamConnection({
  sendUrl: `/api/agents/${sessionId}/message`,
  readUrl: `/api/agents/${sessionId}/stream`,
});

const {
  messages,           // UIMessage[] — reactive
  sendMessage,        // (content: string) => Promise<void>
  isLoading,          // boolean — request-local
  sessionGenerating,  // boolean — from RUN_STARTED/RUN_FINISHED (shared across subscribers)
  status,             // 'ready' | 'submitted' | 'streaming' | 'error'
  error,              // Error | undefined
  stop,               // () => void
} = useChat({
  connection,
  live: true,  // enables subscribe mode
});
```

### `StreamProcessor` event coverage (live mode)

| Event Type | Handled | UI Effect |
|-----------|---------|-----------|
| `TEXT_MESSAGE_START` | Yes | Creates message entry |
| `TEXT_MESSAGE_CONTENT` | Yes | Appends text |
| `TEXT_MESSAGE_END` | Yes | Finalizes message |
| `TOOL_CALL_START` | Yes | Creates tool-call part |
| `TOOL_CALL_ARGS` | Yes | Streams arguments |
| `TOOL_CALL_END` | Yes | Finalizes tool call + result |
| `RUN_STARTED` | Yes | Sets `sessionGenerating = true` |
| `RUN_FINISHED` | Yes | Sets `sessionGenerating = false` |
| `RUN_ERROR` | Yes | Reports error |
| `STEP_STARTED` | Ignored | Native lifecycle chunk; use `CUSTOM` for immediate product status if needed |
| `STEP_FINISHED` | Yes | Accumulates thinking content |
| `MESSAGES_SNAPSHOT` | Yes | Replaces entire message array |
| `CUSTOM` | Yes | Forwards to callback |

---

## Serialization

**StreamChunk from Anthropic adapter**: Plain JSON sufficient. No SuperJson needed.

- `timestamp`: `Date.now()` (number, not Date object)
- `rawEvent`: never populated by Anthropic adapter
- `usage`: plain `{ promptTokens: number, completionTokens: number }`
- All fields are strings, numbers, nulls, or plain objects

**Caveat**: `MESSAGES_SNAPSHOT` events contain `UIMessage[]` with `createdAt?: Date`. If you include this field, strip it or use SuperJson for that specific event type. Simplest: omit `createdAt` from snapshot messages.

---

## Key Constraints and Conventions

1. **Server tool execution must be serialized or registered deterministically**. The current validated TanStack source executes server tools sequentially, so `onBeforeToolCall → ctx.run("tool:<toolName>:<toolCallId>") → { type: "skip", result }` is deterministic. If a future TanStack release truly runs server tools in parallel, register ordered Restate runs before awaiting unordered work.

2. **One stream per agent, not per turn**. Turns append to the same durable stream. Never close the stream after a turn.

3. **`MESSAGES_SNAPSHOT` at every turn end** is mandatory for correct catch-up behavior. Without it, reconnecting clients miss tool call information.

4. **Epoch increments only at turn start**, never on crash recovery. Same epoch on replay enables deduplication. New epoch fences zombie producers from old turns.

5. **`onBeforeToolCall` middleware must be first** in the array. First-win composition means remaining middleware don't get to decide.

6. **Configure `inactivityTimeout`** on the AgentSession handler. Claude with extended thinking can take minutes. Default timeout may be too short.

7. **Do not use `toDurableChatSessionResponse()` unchanged inside Restate**. It is a good HTTP-route helper, but Restate needs awaited writes plus deterministic producer headers.

8. **Use native TanStack/AG-UI chunks on the wire**. Sanitizing `TEXT_MESSAGE_CONTENT.content` is acceptable because the durable transport frontend consumes `delta`. Avoid custom chunk schemas. Use AG-UI `CUSTOM` only for product-specific signals such as `turn_received`, `waiting_for_human`, or `turn_cancelled`.

9. **`materializeSnapshotFromDurableStream()` is snapshot/text oriented**. It handles `MESSAGES_SNAPSHOT`, `TEXT_MESSAGE_START`, and `TEXT_MESSAGE_CONTENT`; it does not reconstruct full tool/result state from raw tool events. Keep Restate K/V or turn-end `MESSAGES_SNAPSHOT` as the canonical full conversation state.

10. **If using `IdempotentProducer`, make batching deterministic**. The TypeScript client recommends it for exactly-once writes, but the default high-throughput settings are not replay-aware. Use a Restate-owned epoch, `autoClaim: false`, `maxInFlight: 1`, and flush at deterministic boundaries.

11. **Use an in-memory local Durable Streams server for this validation**. `@durable-streams/server` defaults to in-memory when `dataDir` is omitted. Electric Cloud URLs are production/hosted deployment concerns, not a requirement for this Restate/TanStack architecture.

---

## Parallel Tool Execution via Code Mode

### Problem

TanStack AI's `executeToolCalls()` uses a sequential `for...of` loop with `yield*` — each tool blocks until complete before the next starts. Combined with Restate's sequential `ctx.run()` journaling, N tool calls take `sum(all durations)` instead of `max(all durations)`. With expensive tools or subagent calls, this is a significant bottleneck.

No built-in config exists to parallelize: no `toolCallStrategy`, no batch middleware hook, no `Promise.all` path in the source.

### Solution: TanStack AI Code Mode

[Code Mode](https://tanstack.com/blog/tanstack-ai-code-mode) shifts the execution model entirely. Instead of the LLM calling tools one at a time (with the framework dispatching them sequentially), the LLM writes a TypeScript program that composes tools — including `Promise.all` for parallel execution.

```typescript
import { createCodeMode } from "@tanstack/ai-code-mode";
import { createNodeIsolateDriver } from "@tanstack/ai-isolate-node";

const { tool, systemPrompt } = createCodeMode({
  driver: createNodeIsolateDriver(),
  tools: serverTools,   // same isomorphic tools
  timeout: 30_000,
});

const responseStream = chat({
  adapter: createTanstackDurableChatAdapter(ctx, config),
  systemPrompts: [SYSTEM_PROMPT, systemPrompt],
  tools: [tool],        // single execute_typescript tool
  messages,
});
```

**How it works:**
- `createCodeMode` returns a single `execute_typescript` tool + a system prompt with typed function stubs
- The LLM writes TypeScript that calls `external_getWeather()`, `external_getTime()`, etc.
- The sandbox executes the code with full async/await and `Promise.all` support
- Tools exposed as `external_*` functions run the actual `.server()` implementations

**Events emitted**: `code_mode:execution_started`, `code_mode:console`, `code_mode:external_call`, `code_mode:external_result`, `code_mode:external_error` — accessible via `onCustomEvent` in `useChat`.

**Restate integration consideration**: The entire code execution (including parallel tool calls) could be wrapped in a single `ctx.run()`, journaling all results as one atomic entry. On replay, the full execution result comes from journal. Individual tool durability is traded for batch-level durability with parallel execution.

**Packages**: `@tanstack/ai-code-mode@0.1.2`, `@tanstack/ai-isolate-node@0.1.2`

**Status**: Not yet implemented. Current architecture uses sequential `onBeforeToolCall` middleware. Code Mode is the recommended upgrade path for parallel tool execution.

---

## References

- [TanStack AI repo](https://github.com/TanStack/ai) — cloned at `/tmp/tanstack-ai-research`
- [Durable Streams repo](https://github.com/durable-streams/durable-streams) — cloned at `/tmp/durable-streams-research`
- [Durable Streams TanStack AI docs](https://durablestreams.com/tanstack-ai) — HTTP-route transport pattern
- [Durable Streams TypeScript client docs](https://durablestreams.com/typescript-client) — `DurableStream` and `IdempotentProducer`
- [Durable Streams server README](https://raw.githubusercontent.com/durable-streams/durable-streams/refs/heads/main/packages/server/README.md) — local Node reference server, in-memory default
- [Electric blog: Durable Transports for your AI SDK](https://electric-sql.com/blog/2026/03/24/durable-transport-ai-sdks) — background and recommended Durable Session flow
- [TanStack AI Code Mode](https://tanstack.com/blog/tanstack-ai-code-mode) — LLM writes TypeScript programs that compose tools with `Promise.all` for parallel execution
- [TanStack AI isomorphic tools](https://tanstack.com/ai/latest/docs/tools/tools) — `toolDefinition()`, `.server()`, `.client()` — define schemas once, implement per environment
- [TanStack AI tool architecture docs](https://tanstack.com/ai/latest/docs/tools/tool-architecture#parallel-tool-execution) — public parallel-tool claim; validated source currently differs for server tools
- [TanStack AI agent loop strategies](https://tanstack.com/ai/latest/docs/reference/functions/untilFinishReason) — `untilFinishReason(["stop", "length"])`, `maxIterations(N)`, `combineStrategies()`
- [TanStack AI AG-UI chunk definitions](https://tanstack.com/ai/latest/docs/protocol/chunk-definitions) — StreamChunk type reference for all AG-UI event types
- [AG-UI SDK compaction](https://docs.ag-ui.com/sdk/js/client/compaction) — `compactEvents()` utility for merging verbose streaming sequences before persistence
- [Restate AI Parallel Tool Calls](https://docs.restate.dev/ai/patterns/parallelization) — `RestatePromise.all()` for parallel `ctx.run()` with deterministic replay; orchestrator tool pattern and custom agent loop pattern
- [TanStack AI Code Mode docs](https://tanstack.com/ai/latest/docs/code-mode/code-mode) — `createCodeMode()` API, isolate drivers, custom events, model compatibility
- [Restate vercel-ai-middleware](https://github.com/restatedev/vercel-ai-middleware) — cloned at `/tmp/restate-ai-middleware-research`
- [AG-UI protocol](https://github.com/ag-ui-protocol/ag-ui) — cloned at `/tmp/agui-research`
- [docs/ARCHITECTURE.md](./ARCHITECTURE.md) — system-level architecture (deployment, primitives, workflows)
- TanStack AI skill files (from cloned repo):
  - `packages/typescript/ai/skills/ai-core/SKILL.md` — core chat() API
  - `packages/typescript/ai/skills/ai-core/tool-calling/SKILL.md` — tool definitions, approval flow
  - `packages/typescript/ai/skills/ai-core/middleware/SKILL.md` — middleware hooks, onBeforeToolCall
  - `packages/typescript/ai/skills/ai-core/custom-backend-integration/SKILL.md` — SubscribeConnectionAdapter
  - `packages/typescript/ai/skills/ai-core/adapter-configuration/SKILL.md` — anthropicText adapter
