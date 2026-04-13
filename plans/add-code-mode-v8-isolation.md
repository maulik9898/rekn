# Add TanStack AI Code Mode with V8 Isolation

## Context

### Why we're doing this

We're building a durable agent orchestration service using TanStack AI + Restate + Durable Streams. The agent has 6 tools (getWeather, getTime, createReminder, searchContacts, rollDice, unitConvert) that the LLM calls during conversation turns.

**The problem**: When the LLM requests multiple tool calls in a single turn (e.g., "get weather for Tokyo AND London"), they execute **sequentially** — each tool blocks until the previous completes. Two layers cause this:

1. **TanStack AI** — `executeToolCalls()` at `tool-calls.ts:491` uses a `for...of` loop with `yield*`. No `Promise.all`, no parallel config, no batch middleware hook. Confirmed via source code and GitHub — no open issue or workaround exists.
2. **Restate** — `ctx.run()` calls within a handler are journaled sequentially. Even `Promise.all([ctx.run(...), ctx.run(...)])` gets serialized (confirmed via Restate admin API journal inspection).

With 6 dummy tools (each 5-10s simulated latency), 10 tool calls take **50-100s** instead of ~10s. In production with real tools (API calls, subagent invocations), this becomes a critical bottleneck.

### What Code Mode solves

[TanStack AI Code Mode](https://tanstack.com/blog/tanstack-ai-code-mode) shifts the execution model entirely. Instead of the LLM calling tools one at a time, it **writes a TypeScript program** that composes tools — including `Promise.all` for parallel execution. The code runs in a secure V8 sandbox via `isolated-vm`.

### Why it composes naturally with our architecture

**Key insight**: The existing `createTanstackDurableToolMiddleware` already wraps any tool in `ctx.run()`. With code mode as the only tool, it wraps the single `execute_typescript` tool in `ctx.run("tool:execute_typescript:<callId>")`. Inside that `ctx.run`, the sandbox runs all tool calls in parallel. We get:

- **Parallelism** — all tools within one code execution run concurrently
- **Batch-level durability** — the entire execution result journaled as one Restate entry
- **On replay** — Restate returns cached result, no sandbox invoked
- **Zero middleware changes** — existing middleware works as-is

---

## Changes

### 1. Install packages

Add to `apps/server/package.json`:
```
"@tanstack/ai-code-mode": "^0.1.2"
"@tanstack/ai-isolate-node": "^0.1.2"
```

Run `bun install`. `isolated-vm` is a native C++ addon — verify it compiles under Bun.

### 2. Create code mode setup module

**New file**: `apps/server/src/agent/lib/code-mode.ts` (~15 lines)

```typescript
import { createCodeMode } from "@tanstack/ai-code-mode";
import { createNodeIsolateDriver } from "@tanstack/ai-isolate-node";
import type { ServerTool } from "@tanstack/ai";

const driver = createNodeIsolateDriver();

export function buildCodeModeTools(tools: ServerTool[]) {
  return createCodeMode({ driver, tools });
}
```

- Driver is module-level (stateless, reusable)
- `buildCodeModeTools` called per-request (returns `{ tool, systemPrompt }`)
- `serverTools` (from `.server()`) already have `.execute` — code mode requires this

### 3. Modify agent-session.ts

**File**: `apps/server/src/restate/services/agent-session.ts`

```diff
+ import { buildCodeModeTools } from "../../agent/lib/code-mode";

  // Inside handler, before chat():
+ const { tool: codeModeTool, systemPrompt: codeModePrompt } =
+   buildCodeModeTools(serverTools);
+ const codeModeTools = [codeModeTool];

  const responseStream = chat({
    adapter: createTanstackDurableChatAdapter(ctx, { ... }),
    agentLoopStrategy: untilFinishReason(["stop", "length"]),
-   systemPrompts: [SYSTEM_PROMPT],
+   systemPrompts: [SYSTEM_PROMPT, codeModePrompt],
-   tools: serverTools,
+   tools: codeModeTools,
-   middleware: [createTanstackDurableToolMiddleware(ctx, serverTools)],
+   middleware: [createTanstackDurableToolMiddleware(ctx, codeModeTools)],
  });
```

### 4. No changes needed

These files work as-is:
- `tanstack-durable-tool-middleware.ts` — wraps `execute_typescript` in `ctx.run()`, sandbox runs tools in parallel inside
- `tanstack-durable-chat.ts` — LLM response still produces standard AG-UI chunks
- `stream-publisher.ts` — `TOOL_CALL_END` still fires for `execute_typescript`
- `apps/server/src/agent/tools/index.ts` — still exports `serverTools` for code mode consumption
- `apps/web/src/routes/index.tsx` — generic `ToolCallPart` renders "execute typescript" tool

---

## Critical Files

| File | Action |
|------|--------|
| `apps/server/package.json` | Add 2 deps |
| `apps/server/src/agent/lib/code-mode.ts` | **Create** (~15 lines) |
| `apps/server/src/restate/services/agent-session.ts` | Modify (~5 lines) |

---

## Risks

1. **`isolated-vm` + Bun**: Native C++ addon may not compile. Fallback: run server with Node.js.
2. **Sandbox timeout**: Default 30s. With 6 tools × 5-10s parallel, max ~10s. Should be fine.
3. **`ctx.run` payload size**: Entire code execution result journaled as one entry. With modest JSON tool outputs, well under 32MB limit.
4. **UI**: Shows "execute typescript" instead of individual tool names. Generic `ToolCallPart` handles this. Can enhance later.

---

## Verification

1. `bun install` — no native compilation errors
2. `bun run check-types` — passes
3. `bun run lint` — passes
4. Send the multi-tool prompt, verify:
   - Tools execute in parallel (~10s total, not 50-100s)
   - Results appear in UI via generic tool call component
   - MESSAGES_SNAPSHOT catch-up works on refresh
5. Check Restate journal via `POST http://localhost:9070/query` — single `tool:execute_typescript:*` entry instead of N individual tool entries

---

## References

- [TanStack AI Code Mode blog](https://tanstack.com/blog/tanstack-ai-code-mode)
- [Architecture doc — Parallel Tool Execution section](../docs/STEP_LEVEL_DURABLE_ARCHITECTURE.md)
- Current handler: `apps/server/src/restate/services/agent-session.ts`
- Current middleware: `apps/server/src/agent/lib/tanstack-durable-tool-middleware.ts`
- Current tools: `apps/server/src/agent/tools/index.ts`
- Packages: `@tanstack/ai-code-mode@0.1.2`, `@tanstack/ai-isolate-node@0.1.2` (dep: `isolated-vm@^6.0.2`)
