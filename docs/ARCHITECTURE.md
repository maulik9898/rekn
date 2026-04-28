# Durable Agent Orchestration Service — Architecture

## Overview

A system for running multiple AI agents durably, with support for tool-call streaming, human-in-loop, subagents (blocking and async), background container tasks, and real-time multi-user observability via Restate Virtual Object snapshots plus Restate pub/sub fanout.

---

## Technology Choices

| Layer | Technology | Role |
|---|---|---|
| **Durable Execution** | [Restate](https://restate.dev) (BSL, self-hosted) | Actor model (Virtual Objects), crash recovery via journal replay, exactly-once tool execution, human-in-loop (Awakeables), durable RPC for subagents |
| **Client Streaming** | Restate pub/sub + oRPC event iterators + TanStack AG-UI | Live fanout of raw `StreamChunk` events. Correctness and reconnect recovery come from AgentSession VO snapshots, not stream replay. |
| **Metadata Store** | PostgreSQL | Workflow DAG definitions, agent configurations, user/org metadata |
| **Workflow DAG Engine** | Custom (thin, on Restate) | Static graph execution, node scheduling, edge condition evaluation |
| **Steer Side-channel** | Redis / in-memory | Mid-turn message injection — checked by agent between tool calls. Bypasses Restate's single-writer queue since steer is ephemeral, not durable. |

### Why Restate (not Temporal, not custom)

- **Virtual Objects = Agent Actors** — native actor model, not a pattern bolted on top of workflows
- **No ContinueAsNew** — no event history limits, no forced state serialization for long-running agents
- **No external DB** — embedded RocksDB, single binary server
- **TypeScript-first** — Vercel AI SDK middleware (`durableCalls`), all AI examples in TypeScript
- **Simpler ops** — single Rust binary vs Temporal's multi-service + external DB deployment
- **Journal-based crash recovery** — `ctx.run()` wraps each step, replayed on crash with zero recovery code

### Why Restate Pub/Sub + VO Snapshots

- **Single source of truth** — `AgentSession` VO state owns committed messages, active run drafts, status, and version.
- **Live fanout only** — Restate pub/sub distributes raw AG-UI chunks to all subscribers but is not transcript storage.
- **Simple reconnect** — clients call `getAgentSessionSnapshot()` after reconnect and then reopen the live subscription from the pub/sub tail.
- **Protocol purity** — oRPC yields TanStack AG-UI `StreamChunk` payloads directly; event IDs live in oRPC metadata, not the payload.
- **Durable execution remains Restate-native** — current LLM calls stay inside Restate journaling; true provider token-by-token delivery is a separate durability tradeoff.

### Deployment Topology

```
┌────────────────────────────────────────┐
│  Your Node.js Process                  │
│                                        │
│  Fastify API  :3000  ← public          │
│    • auth, RBAC, rate limiting         │
│    • calls Restate via typed client    │
│    • exposes oRPC event iterators      │
│                                        │
│  Restate Handlers  :9080  ← internal   │
│    • agent turn loop, tool execution   │
│    • writes VO snapshots and publishes │
│      raw AG-UI chunks to pub/sub       │
│    • NOT exposed to internet           │
└──────────┬─────────┬───────────────────┘
           │         │            │
           ▼         ▼            ▼
┌──────────────┐  ┌──────────────────┐
│  PostgreSQL  │  │  Restate Server  │
│  :5432       │  │  (single binary) │
└──────────────┘  │  :8080 internal  │
                  │  VO state +      │
                  │  pub/sub topics  │
                  └──────────▲───────┘
                             │
                   Clients ──┘ via Fastify/oRPC
```

- **3 processes total**: your app, Restate server, PostgreSQL
- Restate is NOT embeddable — separate process, like a database
- Fastify and Restate handlers run in the same Node.js process, two ports
- Client request flow: Client → Fastify (:3000, auth) → Restate client SDK → Restate server (:8080) → Handlers (:9080)
- Restate handler definitions are imported in Fastify routes for end-to-end type safety (no codegen, just imports)

### Restate Service Mapping

| Architecture Concept | Restate Type | Key | Why |
|---|---|---|---|
| Agent Actor | Virtual Object | `agent_id` | Stateful, single-writer per agent, K/V state for conversation history |
| Agent Executor | Service | — | Stateless, each invocation gets own journal. Runs the turn loop. |
| Sandbox | Virtual Object | `workflow_id` | One sandbox per workflow. Single-writer ensures command serialization. |
| Workflow Executor | Workflow | `workflow_run_id` | Exactly-once per run, queryable state, durable promises for human gates |

---

## Core Primitives

### Agent Actor
A long-lived, stateful process representing a single agent instance. Every agent — whether a workflow node, a dynamically spawned subagent, or a sub-subagent — is an Actor with the same uniform interface.

```
Agent Actor
  ├── POST /queue   → queue message (picked up after current turn ends)
  ├── POST /steer   → inject into current turn (piggybacks next tool result)
  ├── GET  /snapshot → AgentSession VO state (committed messages + active draft)
  └── GET  /stream   → oRPC event iterator over Restate pub/sub AG-UI chunks
```

### Realtime Session Stream
An ordered live fanout topic attached to each Agent Actor. Multiple users/agents can subscribe simultaneously. It is not the source of history: clients repair disconnects by fetching the latest `AgentSession` snapshot and then resubscribing to live AG-UI chunks.

### Turn
One round of agent execution. Starts with a user message (or queued message), ends when the model produces a response with no tool call at the end.

```
Turn = user_message → model_call → [tool_call → tool_result → model_call]* → final_response (no tool call)
```

### Workflow
A user-defined DAG of agents. Each node is an agent type/config. Edges define flow and conditions. The workflow engine schedules agents and passes context between nodes.

---

## Agent State Machine

```
IDLE
  ↓ (user message or queued message)
RUNNING ←─────────────────────────────────────┐
  ↓ (tool calls emitted — one or many)         │
WAITING_FOR_TOOLS                              │
  ↑ steer can arrive here                      │
  ↓ (ALL tool results collected + any steers)  │
RUNNING ───────────────────────────────────────┘
  ↓ (no tool call at end)
COMPLETING → IDLE → drain messageQueue → next turn or CLEANUP

Special states:
  WAITING_FOR_HUMAN — agent called wait_for_human tool, paused until human responds
  WAITING_FOR_SUBAGENT — agent called create_subagent(blocking: true), paused until child completes

Notes:
  - Parallel tool calls: LLMs may emit N tool calls at once. All N execute concurrently.
    We reply to the model only when ALL N complete (success or error). Steer messages
    piggyback this same reply — injected alongside the batch of tool results.
  - CLEANUP: when a turn completes and the message queue is empty, the actor is torn down.
    Committed messages remain in AgentSession VO state; live pub/sub topics are only a fanout pipe.
```

---

## Queue vs Steer

Two ways a user (or another agent) can interact with a running agent:

### Queue
User message is added to a queue. When the current turn completes (agent goes IDLE), the queued message is picked up as the next turn's input.

- Use when: you want the agent to finish its current work first
- Semantics: next turn input

### Steer
User message is injected into the agent's current turn. It piggybacks the next tool result being sent to the model, so the model sees both the tool result AND the steer message.

- Use when: you want to redirect the agent mid-execution
- Semantics: mid-turn context injection

### Implementation

- **Queue** → Restate Virtual Object handler. Single-writer guarantee means concurrent messages auto-queue. No custom queue needed.
- **Steer** → Side-channel (Redis key or in-memory). The turn loop checks for steer messages between tool calls. Bypasses Restate's single-writer because steer is ephemeral, not durable — if the agent crashes mid-turn, pending steers are lost (acceptable).

---

## Subagents

Any agent can spawn subagents via tool calls. Two modes:

### Blocking Subagent
- Parent calls child via `ctx.serviceClient(agentExecutor).run(...)` — durable RPC
- Parent suspends until child completes. Gets child's output as tool result.
- If child crashes, Restate retries it. If parent crashes while waiting, it resumes waiting on recovery.

### Async Subagent
- Parent calls child via `ctx.serviceSendClient(agentExecutor).run(...)` — fire-and-forget
- Returns immediately with invocation ID. Parent continues its turn.
- Child runs independently in background with its own stream.

### Background Subagent Completion
- Child knows parent's agent ID (passed in context at spawn time)
- On completion, child calls `ctx.objectSendClient(agentActor, parentId).subagentComplete(...)` — fire-and-forget callback
- Parent's `subagentComplete` handler writes result to message queue (single-writer ensures no race)
- Parent picks up the result on its next turn

### Subagent Status
- Built-in tool `check_subagent` uses Restate's `ctx.attach(invocationId)` to check if a background subagent has completed
- Not required for most cases — the callback pattern delivers results automatically

Subagents are full Agent Actors — they get their own stream, can be steered/queued, and can spawn their own subagents.

---

## Core Tool Set

Every agent has access to these built-in tools (in addition to any user-configured tools/MCP):

```typescript
// Subagents
create_subagent({ task, context, blocking, tools? })
  → blocking=true:  returns { result } after child completes
  → blocking=false: returns { agent_id, session_id } immediately

// Human in Loop (Restate Awakeable)
wait_for_human({ prompt, options? })
  → creates Restate Awakeable (durable promise, no timeout by default)
  → pauses agent, emits waiting_for_human lifecycle hint with awakeable ID
  → resumes when human responds via Fastify API endpoint (resolves the awakeable)
  → survives crashes indefinitely — no compute cost while suspended

// Container / Sandbox (shared per workflow)
execute_code({ command })
  → executes command in the workflow's shared sandbox (Virtual Object keyed by workflow_id)
  → single-writer ensures commands are serialized — no filesystem race conditions
  → all agents and subagents in a workflow share the same sandbox/container/filesystem

// Any MCP tools (user-configured per agent)
```

---

## Streaming Architecture: Restate + TanStack AG-UI + Pub/Sub

Three orthogonal layers — each solves a different problem:

| Layer | What it does | Package |
|---|---|---|
| **LLM Abstraction** | Model-agnostic chat loop, tool schemas, AG-UI `StreamChunk` events | TanStack AI (`@tanstack/ai`) |
| **Durable State** | Stores committed messages, active run drafts, status, and snapshot version | `AgentSession` Restate Virtual Object |
| **Client Delivery** | Live fanout of raw AG-UI chunks to all subscribers | `@restatedev/pubsub`, oRPC `eventIterator`, TanStack `SubscribeConnectionAdapter` |

### How they compose

State and delivery are separate concerns:

```
Client ── getAgentSessionSnapshot(sessionId) ──► Fastify/oRPC ──► AgentSession VO
    │
    └── subscribeAgentSessionStream(sessionId)
          │
          └── Restate pub/sub topic agent-session:{sessionId}

AgentSession VO turn loop
    ├── creates activeRun draft in VO state
    ├── calls TanStack chat()
    ├── processes chunks with StreamProcessor
    ├── persists activeRun.draftMessages on semantic boundaries/throttle
    ├── publishes raw AG-UI chunks to pub/sub
    └── promotes activeRun.draftMessages to committed messages on success
```

- `AgentSession` VO state is the source of truth.
- Restate pub/sub is the live pipe only; losing pub/sub history is acceptable because clients resync from `getAgentSessionSnapshot()`.
- The stream payload remains a raw TanStack AG-UI `StreamChunk`. Offset or event metadata is carried by oRPC event metadata, not wrapped into the payload.

### Event Types

The agent stream uses current TanStack AG-UI event types:

- `RUN_STARTED`, `RUN_FINISHED`, `RUN_ERROR`
- `TEXT_MESSAGE_START`, `TEXT_MESSAGE_CONTENT`, `TEXT_MESSAGE_END`
- `TOOL_CALL_START`, `TOOL_CALL_ARGS`, `TOOL_CALL_END`
- `STEP_STARTED`, `STEP_FINISHED`
- `CUSTOM` for Rekn lifecycle hints such as turn status

Snapshots are not sent as AG-UI events. Snapshot repair is an API read:

```typescript
getAgentSessionSnapshot(sessionId)
// -> { messages, activeRun, status, version }
```

### Publisher Idempotency

Each pub/sub publish uses a deterministic idempotency key:

```
${sessionId}:${turnEpoch}:${seq}
```

`turnEpoch` is stored in VO state and increments per turn. `seq` increments per AG-UI chunk within the turn.

### Crash During Streaming

- VO state updates that have been persisted remain available via `getAgentSessionSnapshot()`.
- Published pub/sub messages are best-effort live delivery; replay correctness does not depend on retaining them.
- Current v1 LLM calls are still made through the durable Restate turn path and may buffer model chunks inside `ctx.run`.
- If a turn fails or is cancelled, committed messages remain unchanged and `activeRun` is marked `failed` or `cancelled` with the last draft.

### Frontend Flow

- Initial render calls `getAgentSessionSnapshot()`.
- Chat messages are `snapshot.activeRun?.draftMessages ?? snapshot.messages`.
- The TanStack `useChat` connection is a `SubscribeConnectionAdapter`.
- `subscribe()` yields raw `StreamChunk` values from `subscribeAgentSessionStream`.
- `send()` posts the latest user message through `sendAgentSessionMessage`.
- On reconnect or subscription failure, the client refetches the snapshot, calls `chat.setMessages(...)`, and opens a fresh live subscription.

---

## AG-UI Event Format

Each agent's live stream contains raw AG-UI chunks, for example:

```jsonl
{ "type": "RUN_STARTED", "threadId": "..." }
{ "type": "TEXT_MESSAGE_START", "messageId": "..." }
{ "type": "TEXT_MESSAGE_CONTENT", "messageId": "...", "delta": "I need to research..." }
{ "type": "TOOL_CALL_START", "toolCallId": "tc_1", "toolCallName": "create_subagent" }
{ "type": "TOOL_CALL_ARGS", "toolCallId": "tc_1", "delta": "{...}" }
{ "type": "TOOL_CALL_END", "toolCallId": "tc_1" }
{ "type": "TEXT_MESSAGE_END", "messageId": "..." }
{ "type": "RUN_FINISHED", "threadId": "..." }
```

Clients discover tool activity by rendering AG-UI tool-call parts from TanStack `useChat`.

### Turn Cancellation

`POST /cancel` on an agent actor aborts the running turn:
- Aborts in-flight LLM call
- Aborts in-flight tool calls (best-effort — external tools may have side effects)
- Publishes `RUN_ERROR` or app-specific `CUSTOM` lifecycle status as needed
- Marks `activeRun.status` as `cancelled`; committed messages remain unchanged
- Transitions to IDLE, drains queue as normal

---

## Workflow Layer

Separate from individual agent orchestration. Workflows are **dynamic and user-defined** — stored as JSON in PostgreSQL, created/edited via UI (React Flow), executed by a Restate Workflow interpreter at runtime. No code changes or redeployment needed to create new workflows.

### Separation of Concerns
```
Workflow knows:   which nodes run, in what order, what context to pass, edge conditions
Workflow doesn't: know how an agent does its job internally (subagents, tools, etc.)

Agent knows:      its task, its tools, can spawn subagents
Agent doesn't:    know where it sits in a workflow (or if it's in one at all)
```

Agents are portable — same agent config can be reused across different workflows.

### Workflow Definition (stored in PostgreSQL as JSON)

- **Nodes** — each has an `id`, `type`, and typed `config`
- **Edges** — `from`, `to` (null = complete), optional `condition`, `priority` for evaluation order
- **Entrypoint** — which node starts the workflow
- **Loop safety** — per-edge max iteration limits

### Node Types

| Type | What it does | Executed via |
|---|---|---|
| `agent` | Full agent with LLM turn loop, tool calls | `ctx.serviceClient(agentExecutor).run(...)` |
| `code` | Run shell command in shared sandbox | `ctx.serviceClient(sandbox, workflowId).execute(...)` |
| `function` | Run a native TypeScript function (no LLM) | `ctx.run(...)` inline |
| `webhook` | HTTP call to external service | `ctx.run(...)` with fetch |
| `approval` | Human gate — pauses until resolved | Restate durable promise (`ctx.promise(...)`) |

Adding a new node type = add a Zod schema variant + add an executor entry. Type-safe via discriminated unions.

### Edge Conditions

Conditions are **structured data**, not eval'd strings — safe, type-safe, and UI-renderable:
- Operators: `equals`, `not_equals`, `contains`, `gt`, `always`
- Each condition references a `field` in the previous node's output and a `value` to compare
- React Flow UI renders these as dropdowns, not free-text

### Context Accumulation (Data Flow)

The workflow executor maintains an **accumulating context object** — not just "previous node's output":
- Each node reads from the full context and writes its output to its own key
- On loops (e.g., review rejects → back to plan), the plan agent sees BOTH its previous plan AND the reviewer's feedback
- Context is stored in Restate workflow state (`ctx.set("context", ...)`) — survives crashes

### Workflow Executor

Implemented as a **Restate Workflow** (not Virtual Object):
- Exactly-once execution per workflow run ID
- Loads workflow definition from PostgreSQL
- Walks the graph: dispatch node by type → collect output → evaluate edges → advance
- Queryable state: current node, status, context — React Flow UI can show live progress via shared handler
- Durable promises for approval nodes — human resolves via Fastify API
- Cancellation propagates down to running agent/sandbox invocations

### Shared Sandbox

One sandbox per workflow. All nodes (agents, code nodes, subagents) share the same container/filesystem:
- Sandbox = Virtual Object keyed by `workflow_id`
- Workflow passes `sandboxId` (= `workflowId`) to every node
- Single-writer ensures no concurrent filesystem corruption

### Workflow Stream
The workflow itself can expose a pub/sub lifecycle topic showing high-level transitions:
```jsonl
{ "type": "workflow_start", "workflow_id": "..." }
{ "type": "node_start", "node": "plan", "nodeType": "agent", "agent_id": "abc" }
{ "type": "node_complete", "node": "plan", "output_summary": "..." }
{ "type": "edge_evaluated", "from": "review", "to": "plan", "condition": "rejected", "loopCount": 2 }
{ "type": "node_start", "node": "plan", "nodeType": "agent", "agent_id": "def" }
{ "type": "approval_waiting", "node": "deploy_gate", "prompt": "Deploy to prod?" }
{ "type": "approval_resolved", "node": "deploy_gate", "decision": "approved" }
{ "type": "workflow_complete" }
```

---

## Architecture Layers

```
┌─────────────────────────────────────────────┐
│  Client Layer (UI / API consumers)          │
│  - Subscribe to live oRPC event iterators   │
│  - Send queue/steer to any agent            │
│  - View workflow graph + live status         │
├─────────────────────────────────────────────┤
│  API Layer (Fastify :3000)                   │
│  - Auth, RBAC, rate limiting                │
│  - Create workflows, standalone agents      │
│  - Route queue/steer messages               │
│  - Expose snapshots and raw AG-UI streams   │
│  - Resolve awakeables (human responses)     │
├─────────────────────────────────────────────┤
│  Workflow Engine                            │
│  - DAG execution                            │
│  - Node scheduling                          │
│  - Edge condition evaluation                │
│  - Own stream for workflow-level events      │
├─────────────────────────────────────────────┤
│  Agent Runtime                              │
│  - Actor lifecycle (create, run, suspend)   │
│  - Turn loop execution                      │
│  - Queue + Steer inbox management           │
│  - Subagent spawning                        │
│  - Tool execution                           │
├─────────────────────────────────────────────┤
│  Stream Layer                               │
│  - One pub/sub topic per actor/session      │
│  - Ordered live fanout                      │
│  - Multi-subscriber fan-out                 │
│  - Snapshot-based resync                    │
├─────────────────────────────────────────────┤
│  Execution Layer                            │
│  - LLM calls (streaming)                   │
│  - Container sandboxes (code execution)     │
│  - MCP tool servers                         │
│  - External APIs                            │
└─────────────────────────────────────────────┘
```

---

## Future: Teams / Agent-to-Agent Communication

Every agent already exposes queue/steer endpoints. If agents know each other's IDs, they can message each other directly:

- Parent → Child: parent gets child agent_id from create_subagent tool result
- Child → Parent: pass parent_agent_id as context when creating child
- Peer → Peer: agents can be given other agent IDs in their context

This enables team patterns (multiple agents collaborating) with zero additional infrastructure — just a usage pattern on top of the existing primitives.

---

## Crash Recovery & Durability

Handled by Restate's journal-based replay + AgentSession VO state:

- **Checkpointing**: every `ctx.run()` call (each LLM call, each tool call) is a journal entry. Results are persisted before returning.
- **What is checkpointed**: the return value of each `ctx.run()` step + Virtual Object K/V state (`ctx.get`/`ctx.set`)
- **Recovery flow**: process crashes → Restate detects failure → restarts handler → replays journal (completed steps return cached results, not re-executed) → resumes at first incomplete step
- **Idempotency**: completed `ctx.run()` steps are never re-executed on replay. Only the step that was in-flight at crash time re-runs.
- **Pub/sub idempotency**: AG-UI chunk publishes use `${sessionId}:${turnEpoch}:${seq}` idempotency keys to avoid duplicate live events on handler replay.
- **Separation of concerns**: AgentSession VO state provides correctness; Restate pub/sub provides live delivery. A lost live event is repaired by refetching `getAgentSessionSnapshot()`.

### What Restate Does NOT Handle (we build)

- **Steer delivery**: side-channel checked between tool calls (Redis key or in-memory). Restate's single-writer queue blocks concurrent handlers.
- **Client-facing streaming repair**: pub/sub is not retained history; clients must repair via `getAgentSessionSnapshot()` before resubscribing.
- **Workflow DAG routing**: custom graph executor on top of Restate services.

---

## Deferred: Detailed Design Needed

The following areas are acknowledged but intentionally deferred until the core architecture (actor model, streaming primitive, workflow engine) is resolved:

### Context Window Management
How the LLM context is assembled from committed session messages and future transcript storage. Includes: summarization strategy, token budgeting, what to always include vs compress vs drop. The VO message history is the current record; a Postgres transcript table can become the long-term materialized record later.

### Error Handling & Retry Semantics
Policies for: LLM call failures (rate limits, timeouts), tool call errors, subagent crashes, `wait_for_human` timeouts. Retry strategies, backoff, how errors surface to the model vs the user.

### Authentication, Authorization & RBAC
Who can create/steer/queue/cancel agents. Multi-tenant isolation. Stream access control. Workflow-level permissions.

---

## Design Constraints

- **TypeScript throughout** — all services, agents, workflows
- **No vendor lock-in** — prefer open source, self-hostable components
- **License pragmatism** — Restate is BSL (acceptable: we build on it, not resell it; converts to Apache 2.0 after 4 years). Prefer MIT/Apache for everything else.
- **Self-hostable** — the entire system runs on your own infrastructure (Restate server + your app + PostgreSQL)
- **Standard protocols** — HTTP, SSE, MCP — no proprietary wire formats

---

## References

### TanStack AI + AG-UI
- [TanStack AG-UI chunk definitions](https://tanstack.com/ai/latest/docs/protocol/chunk-definitions) — Current stream chunk event types.
- [TanStack connection adapters](https://tanstack.com/ai/latest/docs/chat/connection-adapters) — Custom `useChat` connection adapters.

### Restate (Durable Execution + Realtime Fanout)
- [Restate — AI Overview](https://docs.restate.dev/ai) — Durable agent primitives: Virtual Objects, journaling, awakeables, Vercel AI middleware
- [Restate — Durable Agents Pattern](https://docs.restate.dev/ai/patterns/durable-agents) — Turn loop with `ctx.run()`, tool durability, crash recovery via journal replay
- [Restate — Durable Sessions](https://docs.restate.dev/ai/patterns/durable-sessions) — Virtual Objects as chat sessions, K/V state for conversation history, built-in concurrency control (auto-queuing)
- [Restate — Streaming Responses](https://docs.restate.dev/ai/patterns/streaming-responses) — Tradeoffs around streaming responses from durable handlers.
- [`restatedev/pubsub`](https://github.com/restatedev/pubsub) — Restate pub/sub Virtual Object used for live fanout.
- [Restate — Parallelization Pattern](https://docs.restate.dev/ai/patterns/parallelization) — `RestatePromise.all()` for parallel tool calls, per-step retry with partial progress preservation
- [Restate — AI Examples Repo](https://github.com/restatedev/ai-examples) — Working examples: Vercel AI, OpenAI Agents, custom loops, human-in-loop, multi-agent
- [Durable Coding Agent with Restate + Modal](https://www.restate.dev/blog/durable-coding-agent-with-restate-and-modal) — Production agent: plan → execute loop, sandbox lifecycle, out-of-band streaming, SAGA cleanup
- [Durable Agents with Vercel + Restate](https://www.restate.dev/blog/building-durable-agents-with-vercel-and-restate) — `durableCalls` middleware, Virtual Object chat sessions, awakeable human-in-loop

### Temporal
- [Temporal — Workflows as Actors](https://temporal.io/blog/workflows-as-actors-is-it-really-possible) — Signals, Queries, Updates as actor messages. ContinueAsNew for infinite lifetime. Event history limits.
- [Temporal — AI Cookbook (OpenAI Agents SDK)](https://docs.temporal.io/ai-cookbook/openai-agents-sdk-python) — Agent loop as workflow, tool calls as Activities, human-in-loop via Signals + wait_condition

### Agent Architecture Concepts
- [Overment — Durable Agent Execution](https://cloud.overment.com/agents-1775220913.html) — 10-layer runtime: route → command → queue → scheduler → claim → turn loop → delegation → delivery → persistence → recovery
- [Overment — Agent Flow Diagram](https://cloud.overment.com/flow-1775200270.png) — Visual flow of durable agent execution lifecycle

### Restate Workflows & Patterns
- [Restate — Workflows Overview](https://docs.restate.dev/use-cases/workflows) — Workflows as code, durable execution, serverless deployment
- [Restate — Workflow Tour](https://docs.restate.dev/tour/workflows) — Queries, signaling, timers, sagas, cancellation patterns

### Framework Integration
- [Restate — Encore Integration Guide](https://docs.restate.dev/guides/encore) — Bridge pattern: hosting Restate handlers inside another framework via `createEndpointHandler()`, raw endpoint adapter, HTTP/1.1 registration, typed client generation with `encore-restate-gen`

### Inngest (Agent Patterns)
- [Inngest — Agent Tool Loops](https://www.inngest.com/docs/ai-patterns/agent-tool-loops) — ReAct loop with step-level durability: each LLM call and tool execution wrapped in `step.run()` for checkpointing, parallel tools via `Promise.all` with indexed step IDs, token budgeting, stuck-loop detection
- [Inngest — Sub-Agent Delegation](https://www.inngest.com/docs/ai-patterns/sub-agent-delegation) — Sync delegation via `step.invoke()` (parent blocks, child returns result), async via `step.sendEvent()` (fire-and-forget with event-based callback), sub-agents as isolated functions with own context windows
- [Inngest — Three Patterns for Agentic Systems](https://www.inngest.com/blog/three-patterns-you-need-for-agentic-systems) — Sync ("do this and wait"), Async ("go do this, report back"), Scheduled ("do this later") — three delegation primitives every production agent system needs. Let the model choose the pattern via tool descriptions rather than building routing logic.

### Community Discussion
- [Hacker News — Restate Discussion](https://news.ycombinator.com/item?id=40660251) — Community sentiment, comparisons to Temporal and Durable Objects
