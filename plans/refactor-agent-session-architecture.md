# Refactor: Agent Session Code Architecture + Isomorphic Tools

## Context

The POC is committed and working (`90c92d0` on `poc/agent-orchestration`). The core implementation is in a single 278-line file `apps/server/src/restate/services/agent-session.ts` that mixes 9 concerns: tool definitions, tool execution, LLM adapter wrapping, middleware, input normalization, streaming/publishing, system prompts, model config, and the Restate handler itself.

**Problem**: Adding a second tool means editing the middleware (hardcoded dispatch), duplicating patterns, and remembering name strings. The code is not production-grade — it's a working POC that needs separation of concerns.

**Goal**: Refactor into clean, single-responsibility modules. Use TanStack AI's isomorphic `toolDefinition()` pattern so tool schemas live in the shared contracts package (usable by both server and client), and server implementations are simple `.server()` calls. Adding a new tool should require zero changes to middleware, adapter, or handler code.

**Constraint**: This will be implemented in a NEW session starting from scratch. The plan must be self-contained with enough context for the implementing AI to understand the full architecture.

---

## Architecture Overview

### Current file structure (before):
```
apps/server/src/restate/services/agent-session.ts  ← Everything in one file (278 lines)
packages/contracts/src/schemas/agent-session.ts     ← Zod schemas (WeatherToolInput/Output)
```

### Target file structure (after):
```
packages/contracts/src/
  tools/
    get-weather.ts                    — toolDefinition() with Zod schemas
    index.ts                          — re-exports all tool definitions
  schemas/
    agent-session.ts                  — session schemas (unchanged)
  index.ts                            — updated barrel export

apps/server/src/
  tools/
    get-weather.server.ts             — execute function + .server() call
    index.ts                          — collects all ServerTool[]
  restate/
    lib/
      durable-chat.ts                 — createDurableChatAdapter()
      durable-tool-middleware.ts       — createDurableToolMiddleware()
      stream-publisher.ts             — createChunkPublisher()
    services/
      agent-session.ts                — thin handler (~80 lines)
      greeter.ts                      — unchanged
    endpoint.ts                       — unchanged
    server.ts                         — unchanged
```

---

## Step 1: Create isomorphic tool definitions in contracts

### 1a. Add `@tanstack/ai` dependency to contracts

**File**: `packages/contracts/package.json`

Add `"@tanstack/ai": "^0.10.1"` to dependencies. This is needed for `toolDefinition()`.

### 1b. Create `packages/contracts/src/tools/get-weather.ts`

Move `WeatherToolInputSchema`, `WeatherToolOutputSchema`, and their type exports from `schemas/agent-session.ts` into this file. Add the `toolDefinition()` call.

**Note**: The current `agent-session.ts` handler imports `WeatherToolInputSchema` from contracts but defines the output schema **inline** in the `toolDefinition()` call. The refactored version consolidates both schemas in this contracts file — the inline definition must be removed from the handler.

```typescript
import { toolDefinition } from "@tanstack/ai";
import { z } from "zod";

export const WeatherToolInputSchema = z.object({
  city: z.string(),
});

export const WeatherToolOutputSchema = z.object({
  city: z.string(),
  condition: z.string(),
  temperatureCelsius: z.number(),
});

export type WeatherToolInput = z.infer<typeof WeatherToolInputSchema>;
export type WeatherToolOutput = z.infer<typeof WeatherToolOutputSchema>;

export const getWeatherDef = toolDefinition({
  name: "getWeather" as const,
  description: "Get weather for a city.",
  inputSchema: WeatherToolInputSchema,
  outputSchema: WeatherToolOutputSchema,
});
```

**Note**: Use `as const` on the name string so TanStack AI infers the literal type `"getWeather"` instead of `string`. This enables typed tool-call parts in messages.

### 1c. Create `packages/contracts/src/tools/index.ts`

```typescript
export * from "./get-weather";
```

### 1d. Update `packages/contracts/src/schemas/agent-session.ts`

Remove `WeatherToolInputSchema`, `WeatherToolOutputSchema`, `WeatherToolInput`, `WeatherToolOutput` — they moved to `tools/get-weather.ts`.

Keep: `AgentSessionIdSchema`, `SendAgentSessionMessageInputSchema`, `SendAgentSessionMessageResponseSchema` and their types.

**Note**: `packages/contracts/src/schemas/index.ts` does NOT need updating — it re-exports `* from "./agent-session"` which will simply no longer include the weather types. The weather types will be accessible via the new `tools/` barrel instead.

### 1e. Update `packages/contracts/src/index.ts`

Add: `export * from "./tools";`

**Backward compatibility**: Existing code that imports `WeatherToolInputSchema` from `@rekn/contracts` will still work because the main barrel re-exports from both `./schemas` and `./tools`.

### 1f. Update `packages/contracts/package.json` exports

Add a `"./tools"` export path:
```json
"exports": {
  ".": "./src/index.ts",
  "./contracts": "./src/contracts/index.ts",
  "./schemas": "./src/schemas/index.ts",
  "./tools": "./src/tools/index.ts"
}
```

### 1g. Fix imports in agent-session.ts

The handler currently imports `WeatherToolInputSchema` from `@rekn/contracts`. After the move, it comes from `@rekn/contracts/tools` (or just `@rekn/contracts` since the barrel re-exports). No breaking change if the barrel export is updated.

---

## Step 2: Create server tool implementations

### 2a. Create `apps/server/src/tools/get-weather.server.ts`

```typescript
import { getWeatherDef } from "@rekn/contracts/tools";

export const getWeatherServer = getWeatherDef.server((args) => ({
  city: args.city,
  condition: "sunny",
  temperatureCelsius: 24,
}));
```

`args` is automatically typed as `WeatherToolInput` via `InferSchemaType`. Return type is validated against `WeatherToolOutput`.

### 2b. Create `apps/server/src/tools/index.ts`

```typescript
import { getWeatherServer } from "./get-weather.server";

export const serverTools = [getWeatherServer];
```

**Adding a new tool**: Create `new-tool.server.ts`, import here, add to array. That's it.

---

## Step 3: Extract durable chat adapter

### 3a. Create `apps/server/src/restate/lib/durable-chat.ts`

Extract the `createAnthropicAdapter` function from agent-session.ts. Generalize it:

```typescript
import { compactEvents } from "@ag-ui/client";
import type { StreamChunk } from "@tanstack/ai";
import { createAnthropicChat } from "@tanstack/ai-anthropic";
import type * as restate from "@restatedev/restate-sdk";

interface DurableChatAdapterConfig {
  model: string;
  apiKey: string;
  baseURL?: string;
}

export function createDurableChatAdapter(
  ctx: restate.ObjectContext,
  config: DurableChatAdapterConfig
) {
  const adapter = createAnthropicChat(config.model, config.apiKey, {
    baseURL: config.baseURL,
  });
  let llmCallIndex = 0;

  return {
    ...adapter,
    async *chatStream(options: Parameters<typeof adapter.chatStream>[0]) {
      const stepIndex = llmCallIndex++;
      const chunks = await ctx.run(
        `llm:${stepIndex.toString()}`,
        async () => {
          const buffered: StreamChunk[] = [];
          for await (const chunk of adapter.chatStream(options)) {
            buffered.push(chunk);
          }
          return buffered;
        }
      );

      // StreamChunk (TanStack AI) and BaseEvent (AG-UI) are structurally
      // identical at runtime (same field names, same string event type values)
      // but defined independently. compactEvents merges TEXT_MESSAGE_CONTENT
      // deltas and TOOL_CALL_ARGS into single events, reducing durable stream writes.
      const compacted = compactEvents(chunks as never) as unknown as StreamChunk[];

      for (const chunk of compacted) {
        yield chunk;
      }
    },
    structuredOutput: (
      options: Parameters<typeof adapter.structuredOutput>[0]
    ) => adapter.structuredOutput(options),
  };
}
```

**Key decisions**:
- Model, API key, and base URL are configurable (not hardcoded)
- The `as never as unknown` cast is documented with a comment explaining why
- `compactEvents` import stays here — it's part of the adapter's buffering concern
- `llmCallIndex` counter is per-adapter-instance (one per handler invocation)

---

## Step 4: Extract durable tool middleware

### 4a. Create `apps/server/src/restate/lib/durable-tool-middleware.ts`

```typescript
import type { ChatMiddleware, ServerTool } from "@tanstack/ai";
import type * as restate from "@restatedev/restate-sdk";

export function createDurableToolMiddleware(
  ctx: restate.ObjectContext,
  tools: ServerTool[]
): ChatMiddleware {
  return {
    onBeforeToolCall: async (_middlewareContext, toolContext) => {
      const tool = tools.find((t) => t.name === toolContext.toolName);

      if (!tool?.execute) {
        throw new Error(`Unknown tool: ${toolContext.toolName}`);
      }

      try {
        const result = await ctx.run(
          `tool:${toolContext.toolName}:${toolContext.toolCallId}`,
          async () => tool.execute!(toolContext.args)
        );

        return { type: "skip", result };
      } catch (error) {
        return {
          type: "skip",
          result: {
            error: error instanceof Error ? error.message : String(error),
          },
        };
      }
    },
  };
}
```

**Key decisions**:
- Takes `ServerTool[]` — same array that goes to `chat({ tools })`. No separate Map or registry.
- Dispatches by `.find()` on `tool.name` — name comes from the `toolDefinition()`, never duplicated.
- Error handling returns error to LLM instead of crashing the stream (per architecture doc Fix 1).
- `tool.execute!` non-null assertion is safe because we check `tool?.execute` above.

**Type note**: `ServerTool` is exported from `@tanstack/ai`. Its `execute` property is typed as optional (`execute?`) but `.server()` always sets it. The `!` assertion reflects this.

---

## Step 5: Extract stream publisher

### 5a. Create `apps/server/src/restate/lib/stream-publisher.ts`

```typescript
import type { TanStackChunk } from "@durable-streams/tanstack-ai-transport";

import { appendSessionChunkBatch } from "../../durable-streams/session-stream";

/**
 * AG-UI event types that represent natural streaming boundaries.
 * Flushing at these points ensures clients see complete text blocks
 * and tool calls without waiting for the entire turn to finish.
 */
export const FLUSH_EVENT_TYPES = new Set([
  "TEXT_MESSAGE_END",
  "TOOL_CALL_END",
  "STEP_FINISHED",
  "RUN_FINISHED",
]);

export function createChunkPublisher(
  sessionId: string,
  producerId: string,
  producerEpoch: number
) {
  let seq = 0;
  let buffer: TanStackChunk[] = [];

  const flush = async () => {
    if (buffer.length === 0) return;
    const batch = buffer;
    buffer = [];
    await appendSessionChunkBatch({
      sessionId,
      chunks: batch,
      producerId,
      producerEpoch,
      producerSeq: seq++,
    });
  };

  return {
    push(chunk: TanStackChunk) {
      buffer.push(chunk);
    },
    flush,
    async pushAndMaybeFlush(chunk: TanStackChunk) {
      buffer.push(chunk);
      if (FLUSH_EVENT_TYPES.has(chunk.type)) {
        await flush();
      }
    },
  };
}
```

**Key decisions**:
- Closure-based factory, not a class — one instance per handler invocation, lifecycle is clear.
- `FLUSH_EVENT_TYPES` is a named export so it can be documented and tested independently.
- `seq` increments per batch (one Producer-Seq per HTTP POST), not per chunk.

---

## Step 6: Refactor agent-session.ts to thin handler

### 6a. Rewrite `apps/server/src/restate/services/agent-session.ts`

The handler becomes ~80 lines of pure orchestration:

```typescript
import {
  type TanStackChunk,
  toMessageEchoChunks,
} from "@durable-streams/tanstack-ai-transport";
import { SendAgentSessionMessageInputSchema } from "@rekn/contracts";
import { env } from "@rekn/env/server";
import * as restate from "@restatedev/restate-sdk";
import {
  chat,
  convertMessagesToModelMessages,
  type StreamChunk,
  StreamProcessor,
  type UIMessage,
} from "@tanstack/ai";
import { z } from "zod";

import { serverTools } from "../../tools";
import { ensureSessionStream } from "../../durable-streams/session-stream";
import { createDurableChatAdapter } from "../lib/durable-chat";
import { createDurableToolMiddleware } from "../lib/durable-tool-middleware";
import { createChunkPublisher } from "../lib/stream-publisher";

const MESSAGES_STATE_KEY = "messages";
const TURN_EPOCH_STATE_KEY = "turnEpoch";
const SYSTEM_PROMPT = "You are a personal assistant.";

// --- Input normalization (stays here — single consumer) ---

const TanStackChatInputSchema = z.object({
  messages: z.array(z.custom<UIMessage>()),
  data: z.object({ actorId: z.string().min(1).optional() }).passthrough().optional(),
});

type MessageInput =
  | z.infer<typeof TanStackChatInputSchema>
  | z.infer<typeof SendAgentSessionMessageInputSchema>;

function normalizeInput(/* ... same logic ... */) { /* ... */ }

// --- Restate Virtual Object ---

export const agentSession = restate.object({
  name: "AgentSession",
  handlers: {
    message: async (
      ctx: restate.ObjectContext,
      input: MessageInput
    ): Promise<{ accepted: true }> => {
      const sessionId = ctx.key;
      const currentMessages = (await ctx.get<UIMessage[]>(MESSAGES_STATE_KEY)) ?? [];
      const lastEpoch = (await ctx.get<number>(TURN_EPOCH_STATE_KEY)) ?? 0;
      const turnEpoch = lastEpoch + 1;

      const { messages, latestUserMessage } = normalizeInput({
        input,
        currentMessages,
        fallbackMessageId: ctx.rand.uuidv4(),
      });

      // Stream publisher — batches chunks, flushes at AG-UI boundaries
      const publisher = createChunkPublisher(sessionId, sessionId, turnEpoch);

      await ensureSessionStream(sessionId);

      // Echo user message
      for (const chunk of toMessageEchoChunks(latestUserMessage)) {
        publisher.push(chunk);
      }
      await publisher.flush();

      // Run agent
      const processor = new StreamProcessor({ initialMessages: messages });
      const responseStream = chat({
        adapter: createDurableChatAdapter(ctx, {
          model: "claude-sonnet-4-5",
          apiKey: env.ANTHROPIC_API_KEY,
          baseURL: env.ANTHROPIC_BASE_URL,
        }),
        systemPrompts: [SYSTEM_PROMPT],
        messages: convertMessagesToModelMessages(messages) as never,
        maxTokens: 64_000,
        tools: serverTools,
        middleware: [createDurableToolMiddleware(ctx, serverTools)],
      });

      for await (const chunk of responseStream) {
        processor.processChunk(chunk);
        await publisher.pushAndMaybeFlush(chunk);
      }
      await publisher.flush();

      // Snapshot + persist
      const finalMessages = processor.getMessages();
      publisher.push({ type: "MESSAGES_SNAPSHOT", messages: finalMessages } as TanStackChunk);
      await publisher.flush();

      ctx.set<UIMessage[]>(MESSAGES_STATE_KEY, finalMessages);
      ctx.set<number>(TURN_EPOCH_STATE_KEY, turnEpoch);

      return { accepted: true };
    },

    getHistory: restate.handlers.object.shared(
      async (ctx: restate.ObjectSharedContext) =>
        (await ctx.get<UIMessage[]>(MESSAGES_STATE_KEY)) ?? []
    ),
  },
});

export type AgentSession = typeof agentSession;
```

**What changed**:
- Tool definition, execution, adapter, middleware, publishing — all imported, not defined inline
- `serverTools` is the single source for both `chat({ tools })` and middleware dispatch
- Handler is pure orchestration: read state → normalize → publish → chat → save
- `TanStackChunk` (not `StreamChunk`) is the correct cast for MESSAGES_SNAPSHOT — publisher accepts `TanStackChunk`
- Internal renames for clarity: `normalizeMessageInput` → `normalizeInput`, `TanStackAgentSessionMessageInputSchema` → `TanStackChatInputSchema`, `AgentSessionMessageInput` → `MessageInput`. These are file-internal, no external impact.

---

## Step 7: Remove old imports and run cleanup

After all files are created:
1. Remove `toolDefinition` import from agent-session.ts (moved to contracts)
2. Remove `compactEvents` import from agent-session.ts (moved to durable-chat.ts)
3. Remove `createAnthropicChat` import from agent-session.ts (moved to durable-chat.ts)
4. Remove `ChatMiddleware` import from agent-session.ts (moved to durable-tool-middleware.ts)
5. Remove `appendSessionChunkBatch` import from agent-session.ts (moved to stream-publisher.ts)
6. Run `bun install` (contracts gained `@tanstack/ai` dep)

---

## Step 8: Regenerate lockfile and verify

```bash
rm -rf node_modules apps/*/node_modules packages/*/node_modules bun.lock
bun install
bun run check-types
bun run lint
```

---

## Edge Cases and Gotchas

### 1. Contracts → `@tanstack/ai` dependency
Adding `@tanstack/ai` to contracts means the web app (which also depends on contracts) transitively gains this dependency. This is fine — the web app already has `@tanstack/ai` as a direct dependency.

### 2. The `as never as unknown` cast in durable-chat.ts
`compactEvents()` from `@ag-ui/client` takes `BaseEvent[]` (AG-UI types). TanStack AI's `StreamChunk` is structurally identical but nominally different (string literal union vs enum). The cast is safe at runtime — verified by tests in this session. The comment in the code explains why.

### 3. `ServerTool.execute` is typed as optional
The `Tool` interface has `execute?` (optional). But `toolDefinition().server(fn)` always sets it. The middleware uses `tool.execute!` with a prior `tool?.execute` guard. This is safe.

### 4. `convertMessagesToModelMessages(messages) as never`
This cast exists in the current code. TanStack AI's internal types for model messages don't perfectly align with the public `UIMessage` type. The `as never` bypasses this. It works correctly at runtime. Do not remove it — it's a known TanStack AI typing gap.

### 5. Input normalization — TanStack vs legacy format
The handler accepts two input formats:
- **TanStack**: `{ messages: UIMessage[], data?: { actorId } }` — from `useChat` via `durableStreamConnection`
- **Legacy**: `{ content: string, messageId?, actorId? }` — from oRPC `sendAgentSessionMessage` route

Both paths extract only the latest user message and prepend it to server K/V state (source of truth). Do NOT use the client's full messages array — it may be stale due to Restate's exclusive handler queuing.

### 6. Tool name literal types
Use `as const` on tool name strings in `toolDefinition()` calls to preserve literal types. This enables `InferChatMessages` to provide typed `tool-call` parts on the client (e.g., `part.name === "getWeather"` narrows `part.input` type).

### 7. FLUSH_EVENT_TYPES completeness
The set `["TEXT_MESSAGE_END", "TOOL_CALL_END", "STEP_FINISHED", "RUN_FINISHED"]` covers all current AG-UI boundary events. If TanStack AI adds new terminal event types in future versions, this set may need updating. It's extracted as a named constant for visibility.

### 8. `appendSessionChunk` (single) is dead code
`apps/server/src/durable-streams/session-stream.ts` exports both `appendSessionChunk` (single) and `appendSessionChunkBatch`. Only the batch variant is used anywhere. The single variant can be removed during this refactor or left as-is — it's not breaking.

### 9. Step execution order matters
Steps 1-2 (contracts tools + server tools) must be complete before Step 6 (handler refactor), because the handler imports `serverTools` from `../../tools`. All steps 1-5 can be done in parallel, then Step 6, then Step 7-8.

### 10. Producer-Seq is per-batch, not per-chunk
Each `flush()` call sends one HTTP POST with all buffered chunks as a JSON array. The `Producer-Seq` increments once per POST. On crash recovery, Restate replays the handler and the producer idempotency protocol deduplicates entire batches by seq number.

---

## Files to Read Before Implementing

These files provide critical context:

| File | Why |
|------|-----|
| `apps/server/src/restate/services/agent-session.ts` | Source file being refactored — current 278-line implementation |
| `apps/server/src/durable-streams/session-stream.ts` | `appendSessionChunkBatch`, `ensureSessionStream` — used by stream publisher |
| `packages/contracts/src/schemas/agent-session.ts` | Current home of WeatherTool schemas — being split |
| `packages/contracts/src/index.ts` | Barrel export — needs `tools` re-export added |
| `packages/contracts/package.json` | Dependencies — needs `@tanstack/ai` added |
| `docs/STEP_LEVEL_DURABLE_ARCHITECTURE.md` | Architecture reference — especially "Two Injection Points" and "Key Constraints" |

---

## Verification

1. **`bun install`** — no resolution errors
2. **`bun run check-types`** — passes clean (both server and web)
3. **`bun run lint`** — no lint errors (Ultracite/Biome)
4. **Import verification** — grep confirms no remaining `toolDefinition` or `compactEvents` or `createAnthropicChat` imports in agent-session.ts
5. **Functional test** — start the app, send a message via the UI, verify:
   - Text response streams correctly
   - Tool calls execute and return results
   - Stream shows compacted events (not 30+ individual deltas)
   - Refresh shows full conversation via MESSAGES_SNAPSHOT catch-up
6. **New tool test** — to verify extensibility, the implementing session can optionally add a trivial second tool (e.g., `getTime`) to confirm zero middleware/handler changes are needed

---

## Summary: Adding a New Tool (Post-Refactor)

1. Create `packages/contracts/src/tools/new-tool.ts` with `toolDefinition()` + Zod schemas
2. Re-export from `packages/contracts/src/tools/index.ts`
3. Create `apps/server/src/tools/new-tool.server.ts` with `.server(executeFn)` 
4. Add to `serverTools` array in `apps/server/src/tools/index.ts`
5. Done. No middleware, adapter, handler, or publisher changes.
