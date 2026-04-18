# Unified Tool Execution & Agent Loop Abstraction

## Context

The POC agent orchestration is working (`poc/agent-orchestration` branch) with subagent support (blocking + async), durable streaming, and code mode. But the implementation has accumulated structural debt:

1. **Two-tier tool execution** — Simple tools route through a separate `ToolExecutor` Restate Service (multiple journal entries across two invocations, extra network hop), while system tools (createSubagent, checkSubagent) run inline in the parent handler. The ToolExecutor provides zero practical benefit for current tools.
2. **Thick handler** — `agent-session.ts` mixes 8 concerns: state loading, input normalization, stream setup, user message echo, tool building, LLM loop, stream publishing, subagent callbacks. Adding a second agent type means duplicating all of this.
3. **Plumbing modules** — `restate-tool-proxies.ts` exists solely to shuttle calls to ToolExecutor. `system-tools.ts` exists because some tools bypass ToolExecutor.
4. **UI polling for subagent discovery** — The frontend polls `getSpawnedAgents` every 2s to discover child agent IDs during blocking calls. This is a workaround for not having child IDs in the stream.

**Decision context** (validated through multi-reviewer architecture analysis):
- Restate `ctx.run()` gives equivalent durability to `ctx.serviceClient(toolExecutor).execute()` with fewer journal entries (1 entry in the parent vs multiple entries across two invocations)
- ToolExecutor provides no meaningful fault isolation for current trusted tools
- Restate's recommended pattern for agent tool execution is `ctx.run()` inline
- A separate service is only justified for future MCP/untrusted/sandboxed tools
- Inngest's clean delegation patterns (step.invoke, step.sendEvent) are worth emulating on Restate

---

## Goals

1. **`createAgentLoop()`** — A single abstraction that encapsulates the full agent turn: state → normalize → stream → LLM loop → tools → publish → persist. The Virtual Object handler becomes ~20 lines.
2. **Unified tool execution** — Remove ToolExecutor. Simple tools: `ctx.run()`. Complex tools: factory pattern with ctx. One path for everything.
3. **Clean tool ownership** — Each tool's `.server()` implementation owns its complexity. The executor doesn't know what tools do.
4. **Streaming-first subagent observability** — Subagent tool results carry child IDs. Async mode returns IDs immediately (no polling needed for async). Keep `getSpawnedAgents` as a fallback for blocking mode until stream-based lifecycle events are implemented.

---

## Design: `createAgentLoop`

The core abstraction. Wraps the full agent turn into a single function that the Virtual Object handler calls.

```typescript
// apps/server/src/agent/lib/agent-loop.ts
import type { AgentLoopStrategy } from "@tanstack/ai";

interface AgentLoopConfig {
  ctx: restate.ObjectContext;
  input: MessageInput;
  tools: ServerTool[];
  systemPrompts: string[];
  /** The return type of createTanstackDurableChatAdapter — no standalone ChatAdapter type exists. */
  adapter: ReturnType<typeof createTanstackDurableChatAdapter>;
  /** Controls when the agent loop terminates. Default: untilFinishReason(["stop", "length"]) */
  agentLoopStrategy?: AgentLoopStrategy;
  /** Passed through to the chat() call as modelOptions. */
  modelOptions?: Record<string, unknown>;
  /** Current conversation messages — loaded by the handler, not the loop. */
  messages: UIMessage[];
  /** Producer epoch for durable stream idempotency — computed by the handler. */
  turnEpoch: number;
}

interface AgentLoopResult {
  finalMessages: UIMessage[];
  lastAssistant?: UIMessage;
}

async function createAgentLoop(config: AgentLoopConfig): Promise<AgentLoopResult>
```

**Stateless design**: The loop does NOT read or write Restate K/V state. It receives `messages` and `turnEpoch` as inputs (loaded by the handler) and returns `finalMessages` as output (persisted by the handler). This makes the loop a pure execution engine — composable across different agent types that may store state under different keys, use different state shapes, or skip persistence entirely.

System tools (createSubagent, checkSubagent) independently manage their own operational state (`spawnedAgents`) through their `ctx` reference — this is invisible to the loop. Since `ctx.set()` journals immediately (synchronous `vm.sys_set_state()` in the Restate SDK), system tool state writes are durable at the instant they're called, even mid-loop.

**What it does (in order):**
1. Normalize input — handles TanStack chat format + legacy format (using `messages` from config)
2. Set up publisher — `createChunkPublisher(sessionId, producerId, turnEpoch)`
3. Ensure stream — `ctx.run("ensure-stream", () => ensureSessionStream(sessionId))`
4. Publish seed snapshot — late-joining clients catch up
5. Echo user message — `toMessageEchoChunks()`
6. Run LLM loop — `chat()` with durable adapter + tools + prompts
7. Stream chunks — `publisher.pushAndMaybeFlush()` + intermediate snapshots
8. Final snapshot
9. Return `{ finalMessages, lastAssistant }`

**What it does NOT do:**
- Load or persist Restate K/V state (handler owns the state lifecycle)
- Define the Virtual Object (that's `agentSession`)
- Handle subagent callbacks (that's the `subagentComplete` handler)
- Configure the model/adapter (that's passed in by the caller)
- Know about specific tools (tools are passed in)

This separation means a second agent type (e.g., a workflow node agent with different tools/prompts) reuses `createAgentLoop` with different config — zero duplication.

---

## Design: Unified Tool Execution

### Remove ToolExecutor

**Delete:**
- `apps/server/src/restate/services/tool-executor.ts`
- `apps/server/src/agent/lib/restate-tool-proxies.ts`

**Modify:**
- `apps/server/src/restate/endpoint.ts` — remove `toolExecutor` from services array

### New `buildAgentTools`

Three tool categories, each with a justified wrapping strategy:

```typescript
// apps/server/src/agent/lib/build-agent-tools.ts

export function buildAgentTools(
  ctx: restate.ObjectContext,
  agentSessionDef: AgentSession
): AgentTools {
  // Local counter — NOT module-global. Multiple AgentSession keys can run
  // concurrently in the same Node process; a module-global counter would be
  // shared across sessions, corrupting ctx.run() step names on replay.
  let toolCallCounter = 0;
  const codeModeSet = new Set<string>(codeModeToolNames);

  // 1. Code-mode source tools — RAW, no individual ctx.run() wrapping
  //    They run inside the V8 sandbox batch where generated code may use
  //    Promise.all(tool1(), tool2()). Wrapping individually would serialize
  //    those calls because ctx.run() is sequential in Restate.
  //    Instead, the codeModeTool's own execute is wrapped in a single ctx.run()
  //    below — giving batch-level durability (if the batch crashes, the whole
  //    batch replays, re-executing all inner tool calls).
  const codeModeSource = serverTools.filter(t => codeModeSet.has(t.name));
  const { tool: codeModeTool, systemPrompt: codeModeSystemPrompt } =
    buildCodeModeTools(codeModeSource);

  // Wrap the entire code-mode execution in one ctx.run() for batch durability.
  // Inner tool calls are opaque to Restate — the sandbox is one unit of work.
  const wrappedCodeModeTool: ServerTool = {
    ...codeModeTool,
    execute: async (args: unknown, context?: ToolExecutionContext) => {
      const callIndex = toolCallCounter++;
      try {
        const executeFn = codeModeTool.execute!;
        return await ctx.run(`tool:codeMode:${callIndex}`, () => executeFn(args, context));
      } catch (error) {
        // Let TerminalError propagate — permanent failures should not be masked.
        if (error instanceof restate.TerminalError) throw error;
        // Return error in code-mode output schema shape so the LLM can reason about it.
        return { success: false, error: { message: error instanceof Error ? error.message : String(error) } };
      }
    },
  };

  // 2. Direct tools — wrapped in ctx.run() for per-call durability
  //    These are called by the LLM directly (not through code mode).
  //    TanStack AI executes tool calls sequentially (for...of loop),
  //    so ctx.run() ordering is deterministic.
  //    NOTE: Currently all serverTools are in codeModeToolNames, so this set
  //    is empty. It exists for future tools that are LLM-direct only.
  const directSource = serverTools.filter(t =>
    !codeModeSet.has(t.name) && typeof t.execute === "function"
  );
  const directTools = directSource.map(tool => ({
    ...tool,
    execute: async (args: unknown, context?: ToolExecutionContext) => {
      const callIndex = toolCallCounter++;
      try {
        const executeFn = tool.execute!;
        return await ctx.run(`tool:${tool.name}:${callIndex}`, () =>
          executeFn(args, context)
        );
      } catch (error) {
        // Let TerminalError propagate — it represents a permanent failure
        // that should not be masked as a soft tool result.
        if (error instanceof restate.TerminalError) throw error;
        return { error: error instanceof Error ? error.message : String(error) };
      }
    },
  }));

  // 3. System tools — factory receives ctx, tool handles its own orchestration.
  //    INVARIANT: System tools must NOT be wrapped in ctx.run() because they
  //    call ctx.set(), ctx.objectClient(), ctx.objectSendClient(), ctx.rand —
  //    all of which are forbidden inside ctx.run() closures.
  const systemTools = createSystemTools(ctx, agentSessionDef);

  return {
    tools: [wrappedCodeModeTool, ...directTools, ...systemTools],
    codeModeSystemPrompt,
  };
}
```

**Three categories (each justified):**
| Category | Pattern | Why |
|---|---|---|
| **Code-mode tools** | Inner tools RAW; outer `codeModeTool.execute` wrapped in single `ctx.run("tool:codeMode:N")` | Inner tools run inside V8 sandbox batch where `Promise.all` must work. Wrapping individually would serialize them. The outer `ctx.run()` gives batch-level durability — if the batch crashes, the whole batch replays. **This is a durability regression from the current ToolExecutor approach** (which journals each inner tool call independently), acceptable because current tools are idempotent. |
| **Direct tools** | `ctx.run("tool:name:N", () => tool.execute(args, context))` | LLM calls directly. Sequential execution. Per-call durability with unique step name. `TerminalError` is re-thrown; other errors return `{ error }`. Currently empty set — all server tools are in code-mode. Exists for future LLM-direct-only tools. |
| **Ctx-aware tools** | Factory receives `ctx`, tool uses `ctx.objectClient`, `ctx.rand`, `ctx.get/set` | Need Restate primitives for orchestration (subagents, human-in-loop). **INVARIANT**: Must NOT be wrapped in `ctx.run()` — `ctx.set()` and `ctx.objectClient()` are forbidden inside `ctx.run()` closures. |

Simple tools don't know Restate exists. Complex tools own their orchestration. The builder just wires them together.

---

## Design: Thin Agent Session Handler

After `createAgentLoop` absorbs the complexity:

```typescript
// apps/server/src/restate/services/agent-session.ts

export const agentSession = restate.object({
  name: "AgentSession",
  handlers: {
    message: restate.handlers.object.exclusive(
      { inactivityTimeout: { minutes: 15 }, abortTimeout: { minutes: 5 } },
      async (ctx: restate.ObjectContext, input: MessageInput): Promise<MessageResult> => {
        // Handler owns state lifecycle — loop is stateless
        const messages = (await ctx.get<UIMessage[]>("messages")) ?? [];
        const turnEpoch = ((await ctx.get<number>("turnEpoch")) ?? 0) + 1;

        // Persist epoch BEFORE streaming — fences the producer epoch so that
        // a crash-restart gets a fresh epoch instead of reusing the old one
        // (which would cause durable stream dedup to reject new content).
        ctx.set("turnEpoch", turnEpoch);

        const { tools, codeModeSystemPrompt } = buildAgentTools(ctx, agentSession);

        const { finalMessages, lastAssistant } = await createAgentLoop({
          ctx,
          input,
          tools,
          messages,
          turnEpoch,
          systemPrompts: [SYSTEM_PROMPT, codeModeSystemPrompt],
          adapter: createTanstackDurableChatAdapter(ctx, {
            model: "gpt-5.4-mini",
            apiKey: env.ANTHROPIC_API_KEY,
            baseURL: env.ANTHROPIC_BASE_URL,
          }),
          agentLoopStrategy: untilFinishReason(["stop", "length"]),
          modelOptions: { store: false },
        });

        // Persist conversation state after loop completes
        ctx.set("messages", finalMessages);

        // Async subagent callback (if this session was spawned as a child)
        notifyParentIfSubagent(ctx, agentSession, input, lastAssistant);

        return { accepted: true, finalMessage: lastAssistant };
      }
    ),

    subagentComplete: async (ctx, payload: SubagentCompletePayload) => {
      // 1. Update spawned agents state
      const spawned = (await ctx.get<SpawnedAgent[]>(SPAWNED_AGENTS_KEY)) ?? [];
      ctx.set(SPAWNED_AGENTS_KEY, spawned.map(a =>
        a.agentId === payload.agentId ? { ...a, status: "completed" } : a
      ));

      // 2. Emit lifecycle event on durable stream (for frontend)
      //    Uses SUBAGENT_LIFECYCLE_EVENT constant + satisfies for compile-time type check.
      //    Wrapped in ctx.run() to skip on replay.
      // Use a separate producerId (sessionId + ":callback") to avoid seq collision
      // with the main turn's publisher which uses (sessionId, epoch). Different
      // producerId = independent seq space in the durable stream.
      const epoch = (await ctx.get<number>("turnEpoch")) ?? 0;
      await ctx.run("emit-subagent-completed", async () => {
        const event: SubagentLifecycleEvent = {
          event: "completed",
          agents: [{ agentId: payload.agentId, task: payload.task, status: "completed", result: payload.result }],
        };
        const publisher = createChunkPublisher(ctx.key, `${ctx.key}:callback`, epoch);
        publisher.push({ type: "CUSTOM", timestamp: Date.now(), name: SUBAGENT_LIFECYCLE_EVENT, value: event });
        await publisher.flush();
      });

      // 3. Trigger new turn with typed subagent result (not a fake user message)
      ctx.objectSendClient(agentSession, ctx.key).message({
        content: `Subagent ${payload.agentId} completed task "${payload.task}".\n\nResult:\n${payload.result}`,
        sessionId: ctx.key,
        data: { type: "subagent_result", agentId: payload.agentId, task: payload.task },
      });
    },

    getHistory: restate.handlers.object.shared(
      async (ctx) => (await ctx.get<UIMessage[]>("messages")) ?? []
    ),

    getSpawnedAgents: restate.handlers.object.shared(
      async (ctx) => (await ctx.get<SpawnedAgent[]>("spawnedAgents")) ?? []
    ),
  },
});
```

~30 lines for the message handler vs ~100 today. All the streaming, normalization, publishing, state management complexity is in `createAgentLoop`.

---

## Design: Subagent Tools

### Two tools: `createSubagent` and `checkSubagent`

The agent has two system tools for subagent orchestration. Both are ctx-aware tools (category 3 — they receive `ctx` directly, not wrapped in `ctx.run()`).

#### `createSubagent`

**Contract** (`packages/contracts/src/tools/create-subagent.ts`):
- **Input**: `tasks` array (1-10 items, each with `task: string` and optional `systemPrompt: string`), `blocking: boolean` (default `true`)
- **Output**: `agents` array with `{ agentId, task, status, result, streamUrl }`
- **Description**: "Spawn one or more subagents to work on tasks in parallel."

**Server implementation** (`apps/server/src/agent/lib/system-tools.ts`):
- Generates deterministic child IDs via `ctx.rand.uuidv4()` before any RPC (replay-safe)
- **Blocking mode** (`blocking: true`): Commits children as "running" to state first (so frontend can discover IDs), then spawns all children in parallel via `ctx.objectClient()`, awaits `RestatePromise.allSettled().orTimeout({ minutes: 30 })`, extracts results, updates state to "completed"
- **Async mode** (`blocking: false`): Commits children as "running" to state, fires `ctx.objectSendClient()` fire-and-forget calls, returns immediately with running status. Children call back to parent's `subagentComplete` handler when done.

**Action item**: Remove the `systemPrompt` field from `CreateSubagentInputSchema` in `packages/contracts/src/tools/create-subagent.ts`. It is currently accepted by the schema but silently dropped by the server implementation. Removing it prevents the LLM from hallucinating that it works. If per-subagent prompt overrides are needed in the future, add it back with a proper design that wires through to the child agent session.

#### `checkSubagent`

**Contract** (`packages/contracts/src/tools/check-subagents.ts`):
- **Input**: `agentId: string`
- **Output**: `{ agentId, found, status, task }` (status is `"running" | "completed" | null`)
- **Description**: "Check the status of a specific subagent by its ID."

**Server implementation**: Reads `SPAWNED_AGENTS_KEY` from state, finds the matching agent, returns its status. Simple state lookup — no RPC needed.

**Usage pattern**: The LLM uses `checkSubagent` to poll for async subagent completion when it needs to gate on a result. In blocking mode, this tool is less useful since `createSubagent` already returns results.

### Keep createSubagent as a single tool (blocking + async)

The current single-tool approach with a `blocking` flag is simpler and already works.

### Stream-based subagent discovery (replaces polling)

**Problem**: The frontend needs child agent IDs to subscribe to their durable streams. Previously this used polling via `getSpawnedAgents` every 2s. Polling is eliminated by emitting AG-UI `CUSTOM` events on the parent's stream.

**Mechanism**: TanStack AI's `emitCustomEvent` is available on the `ToolExecutionContext` passed to `tool.execute(args, context)`. Internally, `executeWithEventPolling` drains emitted events every ~10ms via `Promise.race` while the tool executes. Events propagate through the generator chain (`executeServerTool` → `executeToolCalls` → `drainToolCallGenerator` → `chat()`) and reach the agent loop's `for await` — which pushes them to the durable stream publisher. The frontend sees custom events within ~10ms, even while the tool is blocked on a 30-minute `RestatePromise.allSettled()`.

**Event design**: Single event name `subagent:lifecycle`, discriminated by an `event` field:

```typescript
// Emitted by createSubagent tool via context.emitCustomEvent()
interface SubagentLifecycleEvent {
  event: "spawned" | "completed";
  agents: Array<{
    agentId: string;
    task: string;
    status: "running" | "completed";
    result?: string | null;
  }>;
}
```

**Server-side** (`system-tools.ts` — createSubagent tool):

```typescript
const createSubagentTool = createSubagentDef.server(async (args, context) => {
  const children = args.tasks.map(t => ({
    childId: ctx.rand.uuidv4(),
    task: t.task,
  }));

  // 1. Commit to Restate state (durable, immediate journal entry)
  ctx.set(SPAWNED_AGENTS_KEY, [...existing, ...newAgents]);

  // 2. Emit spawned event — wrapped in ctx.run() so it's skipped on replay
  //    (avoids unnecessary duplicate flush to durable stream)
  await ctx.run("emit-subagent-spawned", () => {
    context?.emitCustomEvent(SUBAGENT_LIFECYCLE_EVENT, {
      event: "spawned",
      agents: children.map(c => ({ agentId: c.childId, task: c.task, status: "running" })),
    } satisfies SubagentLifecycleEvent);
  });

  if (args.blocking) {
    const settled = await RestatePromise.allSettled(childCalls).orTimeout({ minutes: 30 });

    // 3. Emit completed event — also wrapped in ctx.run()
    await ctx.run("emit-subagent-completed", () => {
      context?.emitCustomEvent(SUBAGENT_LIFECYCLE_EVENT, {
        event: "completed",
        agents: children.map((c, i) => ({
          agentId: c.childId,
          task: c.task,
          status: "completed",
          result: extractText(settled[i]...),
        })),
      } satisfies SubagentLifecycleEvent);
    });

    return result;
  }

  // Async — tool returns immediately, TOOL_CALL_END also carries IDs
  return result;
});
```

**Frontend** (`use-agent-session.ts`):

```typescript
import {
  SUBAGENT_LIFECYCLE_EVENT,
  SubagentLifecycleEventSchema,
} from "@rekn/contracts";

const chat = useChat({
  id: sessionId,
  connection,
  live: true,
  onCustomEvent: (name: string, data: unknown) => {
    if (name === SUBAGENT_LIFECYCLE_EVENT) {
      // Zod parse at the boundary — runtime validated, fully typed from here
      const parsed = SubagentLifecycleEventSchema.safeParse(data);
      if (!parsed.success) return; // malformed event, ignore

      const { event, agents } = parsed.data;
      switch (event) {
        case "spawned":
          // Add agents to local state → SubagentCard mounts → useAgentSession(childId)
          break;
        case "completed":
          // Update agent status in local state
          break;
      }
    }
  },
});
```

**Timeline for each mode:**

| Mode | `spawned` event | Frontend subscribes to child streams | `completed` event |
|---|---|---|---|
| **Blocking** | ~10ms after tool starts | ~10ms after spawn | After all children finish |
| **Async** | ~10ms after tool starts | ~10ms after spawn | Emitted by `subagentComplete` handler directly on durable stream |

**What gets removed:**
- `apps/web/src/hooks/use-spawned-agents.ts` — polling hook (delete)
- oRPC `getSpawnedAgents` route — can keep as debugging fallback, remove from production frontend
- `SubagentToolCall` polling logic — replace with `onCustomEvent`-driven local state

**What stays:**
- `SPAWNED_AGENTS_KEY` in Restate state — still needed by `subagentComplete` handler
- `SubagentCard` component — unchanged, just receives data from custom events instead of polling
- `getSpawnedAgents` Restate shared handler — keep as debugging/admin fallback

### Typed subagent result messages

**Problem**: The `subagentComplete` callback triggers a new turn by sending a message to the parent. Previously this was a plain user message — the UI showed it as a user bubble and the structured payload was stringified.

**Solution**: Use a custom `subagent-result` part type on the UIMessage. TanStack AI's `convertMessagesToModelMessages` silently skips unknown part types (via `isContentPart()` which only allows `text`, `image`, `audio`, `video`, `document`). So the message carries both:
- A `subagent-result` part — structured metadata for the UI (skipped by LLM conversion)
- A `text` part — content for the LLM (converted normally to `{ role: "user", content: "..." }`)

```typescript
// Shared types (packages/contracts/src/types/subagent.ts)

// --- Subagent lifecycle events (AG-UI CUSTOM events on durable stream) ---

export const SubagentLifecycleEventSchema = z.object({
  event: z.enum(["spawned", "completed"]),
  agents: z.array(z.object({
    agentId: z.string(),
    task: z.string(),
    status: z.enum(["running", "completed"]),
    result: z.string().nullable().optional(),
  })),
});
export type SubagentLifecycleEvent = z.infer<typeof SubagentLifecycleEventSchema>;

/** The AG-UI CUSTOM event name used for all subagent lifecycle events */
export const SUBAGENT_LIFECYCLE_EVENT = "subagent:lifecycle" as const;

// --- Subagent result message part (UIMessage marker for the UI) ---

export interface SubagentResultPart {
  type: "subagent-result";
  agentId: string;
  task: string;
}
```

**Server side** — `normalizeInput` detects the typed input and creates a dual-part message:

```typescript
// In normalizeInput — when data.type === "subagent_result"
if ("data" in input && input.data?.type === "subagent_result") {
  const { agentId, task } = input.data;
  const latestUserMessage: UIMessage = {
    id: fallbackMessageId,
    role: "user",
    parts: [
      { type: "subagent-result", agentId, task } as SubagentResultPart,
      { type: "text", content: input.content },
    ],
  };
  return { messages: [...currentMessages, latestUserMessage], latestUserMessage };
}
```

**Frontend** — `MessageRow` checks for the marker part:

```typescript
function MessageRow({ message, sessionId }) {
  const isUser = message.role === "user";
  const subagentPart = message.parts.find(p => p.type === "subagent-result");

  if (subagentPart) {
    // Render as subagent result — different style, agent icon, collapsible, etc.
    return <SubagentResultMessage message={message} meta={subagentPart} />;
  }
  // ... normal user/assistant rendering
}
```

**Contract change** — add `data` to `SendAgentSessionMessageInputSchema` (`packages/contracts/src/schemas/agent-session.ts`):

```typescript
export const SubagentResultDataSchema = z.object({
  type: z.literal("subagent_result"),
  agentId: z.string(),
  task: z.string(),
});

export const SendAgentSessionMessageInputSchema = z.object({
  sessionId: AgentSessionIdSchema,
  messageId: z.string().min(1).optional(),
  actorId: z.string().min(1).max(120).optional(),
  content: z.string().trim().min(1).max(8000),
  data: z.discriminatedUnion("type", [
    SubagentResultDataSchema,
  ]).optional(),
});
```

The `data` field is a discriminated union — extensible for future typed message variants (e.g., `human_in_loop_response`, `workflow_event`). The oRPC route validates it. The Restate internal RPC also passes through `normalizeInput` which parses the same schema.

**E2E type flow:**
```
subagentComplete (SubagentCompletePayload)
  → message input with data: SubagentResultDataSchema (validated by Zod)
  → normalizeInput creates UIMessage with [SubagentResultPart, TextPart]
  → durable stream carries the UIMessage
  → frontend reads SubagentResultPart → renders differently
  → convertMessagesToModelMessages skips SubagentResultPart → LLM sees only text
```

---

## Step-by-Step Implementation

### Step 1: Create shared types (`packages/contracts`)

**New file:** `packages/contracts/src/types/subagent.ts`
- `SubagentLifecycleEventSchema` (Zod), `SubagentLifecycleEvent` type, `SUBAGENT_LIFECYCLE_EVENT` constant
- `SubagentResultPart` interface, `SubagentResultDataSchema`

**Modify:** `packages/contracts/src/schemas/agent-session.ts`
- Add `data` discriminated union field to `SendAgentSessionMessageInputSchema`

**Modify:** `packages/contracts/src/tools/create-subagent.ts`
- Remove `systemPrompt` field from `CreateSubagentInputSchema`

### Step 2: Create `createAgentLoop` abstraction

**New file:** `apps/server/src/agent/lib/agent-loop.ts`

Stateless execution engine — receives `messages` + `turnEpoch` as inputs, returns `{ finalMessages, lastAssistant }`. Extract from `agent-session.ts`:
- Input normalization (including `subagent_result` variant handling)
- Publisher creation + stream setup
- Seed snapshot + user message echo
- LLM chat loop with streaming
- Intermediate snapshots on TOOL_CALL_END/STEP_FINISHED
- Final snapshot
- Return result (NO `ctx.get`/`ctx.set` calls)

### Step 3: Slim down `agent-session.ts`

Rewrite the `message` handler to use `createAgentLoop()`:
- Handler owns state: reads messages/epoch, fences epoch before loop, persists messages after loop
- Rewrite `subagentComplete` handler: emit `subagent:lifecycle` completed event on durable stream (with `:callback` producerId), send typed message input with `data: { type: "subagent_result" }`
- Extract `notifyParentIfSubagent()` as a helper
- Keep `getHistory`, `getSpawnedAgents` as-is

### Step 4: Rewrite `buildAgentTools`

Replace the three-path logic (proxy + code-mode proxy + system tools) with the new three-category approach (code-mode batch wrapper + ctx.run direct wrapper + system tool factories). Remove all `createRestateToolProxies` and `ToolExecutor` imports. This step must come BEFORE deleting the files — otherwise the build breaks between steps.

### Step 5: Remove ToolExecutor

- Delete `apps/server/src/restate/services/tool-executor.ts`
- Delete `apps/server/src/agent/lib/restate-tool-proxies.ts`
- Update `apps/server/src/restate/endpoint.ts` — remove `toolExecutor` import + services array entry
- **Deployment migration** (see Risks section for details):
  1. Drain or cancel any in-flight `ToolExecutor` invocations via `restate invocations cancel`
  2. Note that any AgentSession invocations journaled with `ctx.serviceClient(toolExecutor)` entries are NOT replay-compatible — they must be cancelled
  3. Register with `restate deployments register --force` (Restate may reject registration if it detects a previously registered service is now missing)

### Step 6: Move shared utilities to `utils.ts`

Create `apps/server/src/agent/lib/utils.ts` with:
- `extractText()` — currently private in `system-tools.ts`, duplicated inline in `agent-session.ts` lines 144-148
- `SPAWNED_AGENTS_KEY` — currently duplicated in `agent-session.ts` (line 27) and `system-tools.ts` (line 12)

Delete from `system-tools.ts`: `truncateResult()`, `MAX_RESULT_LENGTH` — no longer needed. Remove the `truncateResult` import and usage from `agent-session.ts` `subagentComplete` handler (pass `payload.result` directly).

Update remaining imports in `agent-session.ts` and `system-tools.ts` to point at `utils.ts`.

### Step 7: Clean up state key constants

- `MESSAGES_STATE_KEY` and `TURN_EPOCH_STATE_KEY` stay in `agent-session.ts` — the handler now owns state reads/writes, so these belong where they're used. Alternatively, use string literals inline since the handler is the only consumer and the keys are simple (`"messages"`, `"turnEpoch"`).
- `SPAWNED_AGENTS_KEY` moves to `utils.ts` (used by both `agent-session.ts` subagentComplete handler and `system-tools.ts`)

### Step 8: Stream-based subagent discovery + typed result messages

**Server**:
- Update `createSubagent` tool in `system-tools.ts` to accept `context` parameter and emit `subagent:lifecycle` events via `context.emitCustomEvent()`. Emit `spawned` before blocking/fire-and-forget, `completed` after `allSettled` returns. Wrap in `ctx.run()` to skip on replay.
- Update `normalizeInput` to detect `data.type === "subagent_result"` and create dual-part UIMessage with `[SubagentResultPart, TextPart]`.

**Frontend**:
- Add `onCustomEvent` handler to `useAgentSession` hook with Zod-validated `SubagentLifecycleEventSchema.safeParse()`.
- Update `MessageRow` to detect `subagent-result` part type and render differently from normal user messages.
- Remove polling from `SubagentToolCall` component — replace with `onCustomEvent`-driven local state.
- Delete `use-spawned-agents.ts` hook.

### Step 9: Verify and clean up

- `bun run check-types` — all types pass
- `bun run lint` — no lint errors
- Verify the Restate endpoint only registers `[greeter, agentSession]`
- Manual test: send messages, verify tool calls work, verify subagent blocking + async

---

## Verified Risks & Mitigations

### RISK: Parallel tool call journal determinism

If TanStack AI dispatches parallel tool calls via native `Promise.all()`, multiple `ctx.run()` calls could complete in different orders on replay, violating Restate's journal determinism.

**Mitigation**: TanStack AI's `executeToolCalls` uses a sequential `for...of` loop with `yield*` — tools execute one at a time, not in parallel. This is confirmed in the code-mode plan (`add-code-mode-v8-isolation.md`): "TanStack AI executeToolCalls() at tool-calls.ts:491 uses a for...of loop with yield*. No Promise.all." So `ctx.run()` wrapping is safe — each tool call produces one journal entry in deterministic order.

**Note**: Code mode IS the parallel execution path. Inside the V8 sandbox, generated code may call `Promise.all(tool1(), tool2())`. These calls cross back to the host via `ivm.Reference` and hit the `ctx.run()`-wrapped execute functions. However, the entire code-mode execution is a single `ctx.run("tool:codeMode")` in the parent — the inner tool calls are NOT individual journal entries. The sandbox is opaque to Restate. This is the correct pattern (batch-level durability).

### RISK: Code mode compatibility

**CRITICAL — resolved by design.** Code mode encourages `Promise.all` for parallel tool calls inside the V8 sandbox. If individual inner tools were wrapped in `ctx.run()`, the calls would be serialized (ctx.run is sequential in Restate), breaking parallelism — the entire point of code mode.

**Resolution**: Inner code-mode source tools are passed RAW (unwrapped) to `buildCodeModeTools`. They run inside the sandbox batch without individual journaling. The outer `codeModeTool.execute` is wrapped in a single `ctx.run("tool:codeMode:N")` — giving batch-level durability. If the batch crashes, the entire batch replays, re-executing all inner tool calls.

**Durability regression (accepted)**: The current implementation wraps each inner code-mode tool call through `createRestateToolProxies` → `ToolExecutor`, giving per-tool journaling. The new approach shifts to batch-level durability. This is acceptable because:
1. Current code-mode tools (rollDice, getWeather, etc.) are idempotent — replaying them is safe.
2. The batch-level approach preserves `Promise.all` parallelism, which is the core value of code mode.
3. Future non-idempotent tools should be excluded from `codeModeToolNames` and placed in the direct-tools category.

V8 isolate calls `tool.execute` in the host Node.js process via `ivm.Reference.applySyncPromise()`. The closure has full access to the host environment. Code mode doesn't run tool implementations inside the sandbox — it only runs the generated TypeScript orchestration code.

### RISK: ToolExecutor removal — in-flight invocations

Removing `ToolExecutor` from the endpoint means Restate has no handler for any in-flight or queued `ToolExecutor.execute` invocations. AgentSession invocations that were journaled with `ctx.serviceClient(toolExecutor)` entries cannot replay correctly.

**Mitigation**: This is a POC-stage deployment, not a production cutover. Before redeploying:
1. Ensure no agent sessions are actively mid-turn (`restate invocations ls --service AgentSession`)
2. Cancel any in-flight ToolExecutor invocations (`restate invocations cancel --service ToolExecutor`)
3. Register with `--force` flag: `restate deployments register --force <endpoint>`
4. Accept that any sessions from before the deployment are not resumable (POC constraint)

### NOTE: `StreamProcessor` in createAgentLoop

The current handler uses `new StreamProcessor({ initialMessages: messages })` to maintain an in-memory copy of messages for intermediate snapshots. This must be included in `createAgentLoop` — it's not a separate concern, it's integral to the streaming loop.

### NOTE: Producer idempotency on replay

`publisher.flush()` calls (which write to Durable Streams) are NOT wrapped in `ctx.run()`. On Restate replay, these flushes re-execute. The producer idempotency headers (`producerId`, `producerEpoch`, `producerSeq`) handle dedup — the `seq` counter resets to 0 on each invocation, which is deterministic on replay. This is an existing pattern, unchanged by the refactoring.

**Fixed in this refactoring**: The pre-existing code persisted `turnEpoch` AFTER streaming, meaning a mid-stream crash would reuse the same epoch on retry (causing durable stream dedup to reject new content). The new handler persists `turnEpoch` BEFORE calling `createAgentLoop` — the epoch is fenced immediately, so a crash-restart always gets a fresh epoch. `messages` is still persisted after the loop, which is correct — partial messages from a crashed turn are meaningless.

---

## File Changes Summary

| File | Action | Notes |
|---|---|---|
| `apps/server/src/agent/lib/agent-loop.ts` | **New** | `createAgentLoop()` — stateless execution engine. Receives `messages` + `turnEpoch` as inputs, returns `finalMessages` + `lastAssistant`. Includes `StreamProcessor`, `SNAPSHOT_EVENT_TYPES`, `publishSnapshot`, snapshot logic. Does NOT read/write Restate K/V state. |
| `apps/server/src/agent/lib/utils.ts` | **New** | `extractText()`, `SPAWNED_AGENTS_KEY` — shared helpers/constants used by agent-session.ts and system-tools.ts |
| `apps/server/src/restate/services/agent-session.ts` | **Simplify** | Handler uses `createAgentLoop()`, ~30 lines. Import `extractText`, `SPAWNED_AGENTS_KEY` from `utils.ts`. Remove `truncateResult` import and usage. Replace inline text extraction with shared `extractText`. |
| `apps/server/src/agent/lib/build-agent-tools.ts` | **Rewrite** | Three categories: code-mode batch wrapper (`ctx.run("tool:codeMode:N")`), direct tool wrapper (`ctx.run("tool:name:N")` with `TerminalError` passthrough), system tool factories. Local `toolCallCounter` closure. Remove `createRestateToolProxies` import. |
| `apps/server/src/agent/lib/system-tools.ts` | **Simplify** | Import `extractText`, `SPAWNED_AGENTS_KEY` from `utils.ts`. Remove `truncateResult`, `MAX_RESULT_LENGTH`, and local `extractText` definitions. Keep subagent logic unchanged. |
| `apps/server/src/restate/services/tool-executor.ts` | **Delete** | Over-abstraction — ctx.run() is sufficient |
| `apps/server/src/agent/lib/restate-tool-proxies.ts` | **Delete** | Plumbing for deleted ToolExecutor |
| `apps/server/src/restate/endpoint.ts` | **Modify** | Remove `toolExecutor` import + services array entry. Register with `--force` after deployment. |
| `packages/contracts/src/tools/create-subagent.ts` | **Modify** | Remove `systemPrompt` field from `CreateSubagentInputSchema`. |
| `packages/contracts/src/schemas/agent-session.ts` | **Modify** | Add `data` field (discriminated union with `SubagentResultDataSchema`) to `SendAgentSessionMessageInputSchema`. Add `SubagentResultPart` type export. |
| `packages/contracts/src/types/subagent.ts` | **New** | `SubagentLifecycleEventSchema` (Zod), `SubagentLifecycleEvent` type, `SUBAGENT_LIFECYCLE_EVENT` constant, `SubagentResultPart` interface, `SubagentResultDataSchema` — shared types for stream events and typed messages. |
| `apps/web/src/hooks/use-agent-session.ts` | **Modify** | Add `onCustomEvent` handler to `useChat` for `subagent:lifecycle` events. |
| `apps/web/src/components/subagent-preview.tsx` | **Modify** | Replace polling-based discovery with `onCustomEvent`-driven local state. |
| `apps/web/src/hooks/use-spawned-agents.ts` | **Delete** | Polling hook replaced by stream-based `subagent:lifecycle` events. |

---

## Future: When to Reintroduce a Separate Tool Service

Build a purpose-built `McpToolExecutor` (not a generic dispatcher) when:
- **MCP / untrusted tools** — unknown code needing blast radius isolation
- **Remote webhook tools** — independent retry/timeout policies
- **Sandboxed execution** — separate scaling, container isolation
- **Per-tool cancellation** — ops needs to kill individual tool runs

At that point, the service earns its abstraction through genuine isolation requirements — not as a generic dispatcher for `rollDice`.

---

## Resolved: Streaming-First Subagent Observability

~~Previously deferred~~ — now implemented via `context.emitCustomEvent("subagent:lifecycle", ...)` in the `createSubagent` tool. No publisher plumbing needed — TanStack AI's `executeWithEventPolling` handles mid-execution event delivery through the existing generator chain. See "Stream-based subagent discovery" section above for full design.

---

## References

### Restate (Durable Execution)
- [Restate — AI Overview](https://docs.restate.dev/ai) — Durable agent primitives, Virtual Objects, journaling
- [Restate — Durable Agents Pattern](https://docs.restate.dev/ai/patterns/durable-agents) — Turn loop with `ctx.run()`, tool durability, crash recovery via journal replay. Documents the `ctx.run()` pattern for tool execution within the agent handler.
- [Restate — Parallelization Pattern](https://docs.restate.dev/ai/patterns/parallelization) — `RestatePromise.all()` for parallel tool calls. Warning: parallel tool calls using ctx can replay in different order.
- [Restate — Durable Sessions](https://docs.restate.dev/ai/patterns/sessions) — Virtual Objects as chat sessions, K/V state for conversation history

### Inngest (Agent Patterns — Design Inspiration)
- [Inngest — Agent Tool Loops](https://www.inngest.com/docs/ai-patterns/agent-tool-loops) — ReAct loop with step-level durability. **Key takeaway**: each LLM call and tool execution is a named, observable step (`step.run("think")`, `step.run("tool-getWeather-0")`). Clean naming improves observability.
- [Inngest — Sub-Agent Delegation](https://www.inngest.com/docs/ai-patterns/sub-agent-delegation) — Sync via `step.invoke()` (parent blocks), async via `step.sendEvent()` (fire-and-forget with event callback). **Key takeaway**: sub-agent is just another tool — no special routing. The tool's implementation handles the delegation.
- [Inngest — Three Patterns for Agentic Systems](https://www.inngest.com/blog/three-patterns-you-need-for-agentic-systems) — Sync, async, scheduled delegation. **Key takeaway**: give the model all delegation tools and let it choose the pattern via tool descriptions. Don't build routing logic.

### Architecture Analysis (This Session)
- **ToolExecutor removal justified**: 3 independent reviewers (arch-review agent, codex rescue, Restate skill-based analysis) unanimously recommended removing ToolExecutor. `ctx.run()` provides equivalent durability with fewer journal entries.
- **Inngest vs Restate evaluation**: Deep comparison using actual skill docs confirmed Restate is the correct runtime. Inngest lacks native K/V state per entity, has 1,000 step limit, no true single-writer, and requires timeouts on all waits. Restate's Virtual Object model directly matches Rekn's actor-shaped architecture.
- **Tool logic belongs in tool definitions**: Each tool's `.server()` implementation should own its complexity (Inngest pattern). The executor/runner is a thin dispatcher, not a domain-aware orchestrator.

### Durable Streams
- [Durable Streams](https://durablestreams.com) — Append-only SSE streams, offset-based reconnection, producer idempotency, multi-subscriber fan-out
- [Durable Streams + Rivet Actors (PDF)](./Durable%20Streams%20+%20Rivet%20Actors.pdf) — Actors as brains, streams as pipes
