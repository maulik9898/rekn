# Todo

- [x] Confirm small architecture for the first AI SDK + Restate agent.
- [x] Add Restate-free agent runtime types.
- [x] Add a Restate-wrapped language model helper.
- [x] Add a simple weather agent with a dummy `getWeather` tool.
- [x] Add and register a Restate service that invokes the weather agent.
- [x] Run `bun run fix`.
- [x] Run type checking.
- [x] Run lint.

## Review

- Added a Restate-free `AgentRuntime` capability type.
- Added a Restate-wrapped language model helper using AI SDK middleware.
- Added a simple weather `ToolLoopAgent` with a dummy `getWeather` tool.
- Added and registered `AgentRunner.runWeatherAgent`.
- Verification passed: `bun run fix`, `bun run check-types`, `bun run lint`.

## Durable Session Vercel Slice

- [x] Inspect current server routing, web routes, contracts, and installed Durable Streams APIs.
- [x] Add a typed Vercel AI SDK session stream protocol.
- [x] Add Durable Streams read/write helpers for one stream per session.
- [x] Add a Restate `AgentSession` Virtual Object that writes user messages and assistant chunks to the same session stream.
- [x] Expose Fastify endpoints for sending messages and subscribing to the session stream.
- [x] Add a simple web chat UI that syncs across tabs via the session stream.
- [x] Run `bun run fix`, `bun run check-types`, and `bun run lint`.

## Durable Session Review

- Implemented one durable stream per agent session, keyed as `sessions/{sessionId}`.
- Added a Restate `AgentSession` Virtual Object to serialize same-session turns, persist message history, and append user messages plus Vercel AI SDK UI chunks to Durable Streams.
- Added Fastify/oRPC entry points for sending messages and subscribing to the session stream.
- Added a simple web UI that materializes Vercel AI SDK `UIMessageChunk` values back into chat messages for multi-tab/session sync.
- Verification passed: `bun run fix`, `bun run check-types`, `bun run lint`.
- Restate registration passed and added `AgentSession` revision 1.
- Fixed a Restate replay mismatch by removing per-chunk context operations from assistant streaming and using deterministic Durable Streams append sequence IDs.
- Re-registered `AgentSession` revision 2 and killed two stuck `AgentSession/demo/message` invocations that were blocking the `demo` object queue.
- Replaced global Durable Streams `stream-seq` usage with per-message `IdempotentProducer` writes to avoid sequence regressions on long-lived session streams.
- Re-registered `AgentSession` revision 3 and killed the stuck `demo` invocation created by the prior sequence-regression version.

## Architecture Docs Validation

- [x] Read `docs/ARCHITECTURE.md` end to end and extract durable orchestration claims.
- [x] Read `docs/STEP_LEVEL_DURABLE_ARCHITECTURE.md` end to end and extract TanStack AI step-level claims.
- [x] Validate cross-document consistency for agent actors, turn lifecycle, streams, subagents, human gates, and workflow execution.
- [x] Validate claims against current repository code and contracts.
- [x] Validate TanStack AI and Durable Streams source-level claims against local clones or installed packages.
- [x] Identify issues, gaps, contradictions, and implementation risks.
- [x] Record review findings and verification notes.
- [x] Update `docs/STEP_LEVEL_DURABLE_ARCHITECTURE.md` with the validated Durable Streams TanStack transport, producer idempotency, local in-memory stream server, and parallel-tool findings.

## Architecture Docs Validation Review

- High: The two docs conflict on the AI runtime owner. `docs/ARCHITECTURE.md` describes Vercel AI SDK (`streamText`, `durableCalls`, `toDurableStreamResponse`), while `docs/STEP_LEVEL_DURABLE_ARCHITECTURE.md` says TanStack AI owns the loop with `chat()`/`anthropicText()`. The repo currently matches the Vercel/custom-stream POC, not the TanStack target.
- High: The stream schema is not canonical. `docs/ARCHITECTURE.md` shows a domain activity log (`turn_start`, `token`, `tool_call`, `waiting_for_human`), the step-level doc says raw AG-UI chunks (`RUN_STARTED`, `TEXT_MESSAGE_*`, `MESSAGES_SNAPSHOT`), and the repo currently emits a custom `type: "chunk"` row protocol.
- High: Tool-call concurrency is unresolved. TanStack's public docs describe parallel tool execution, but the local TanStack TypeScript source executes server tools sequentially with `for...of` and `yield* executeServerTool(...)`. `docs/ARCHITECTURE.md` assumes concurrent tools; the step-level doc assumes sequential tools but still mentions parallel FIFO ordering.
- High: Producer idempotency is required by both docs but not implemented in the repo. Current appends are raw `fetch()` calls without `Producer-Id`, `Producer-Epoch`, or `Producer-Seq`; duplicates are explicitly accepted in the current POC comments.
- High: The broad platform primitives in `docs/ARCHITECTURE.md` are future design, not current code. Queue/steer/cancel handlers, subagents, awakeables, workflow executor, sandbox object, and workflow stream are not implemented.
- Medium: `Producer-Id` is inconsistently scoped as `agentId` in `docs/ARCHITECTURE.md` and `sessionId` in the step-level doc. Since stream identity and dedupe identity are tightly coupled, this must be normalized.
- Medium: Error handling is simultaneously deferred in `docs/ARCHITECTURE.md` and specified as a required `onBeforeToolCall` try/catch/abort policy in the step-level doc.
- Medium: The target TanStack stack lists packages that are not installed in the repo (`@tanstack/ai-react`, `@durable-streams/tanstack-ai-transport`, `@tanstack/ai-anthropic` in app dependencies).
- Medium: `durableStreamConnection` catch-up only materializes snapshots and text chunks; tool/state/custom/reasoning event recovery depends on a final `MESSAGES_SNAPSHOT`, not replaying all event families.
- Low: `onBeforeToolCall` skip behavior and first-win user middleware ordering are validated against the local TanStack source, with the caveat that the engine prepends internal devtools middleware before user middleware.
- Low: Durable Streams producer idempotency semantics are validated in the local clone: all three producer headers are required, duplicate seq returns 204, stale epoch returns 403, and sequence gaps return 409.
- Unverified: The step-level doc's claim that Restate journaling is positional/handle-based rather than name-based was not supported by the local clones or installed packages checked in this pass. Keep it as an inference unless backed by a primary Restate SDK/runtime citation.
- Applied the validated conclusions to `docs/STEP_LEVEL_DURABLE_ARCHITECTURE.md`: use `durableStreamConnection`, use `toDurableChatSessionResponse()` only as an HTTP-route pattern, keep Restate writes awaited and producer-idempotent, use native AG-UI chunks, prefer local `@durable-streams/server` in-memory streams for validation, and treat TanStack's public parallel-tool docs as an upstream-risk note because the validated source currently executes server tools sequentially.

## TanStack Durable Agent Implementation

- [x] Install latest TanStack/Durable packages in server and web workspaces.
- [x] Add local in-memory Durable Streams server support and env defaults.
- [x] Implement native AG-UI durable stream helpers.
- [x] Replace the `AgentSession.message` loop with TanStack AI `chat()` while keeping Vercel packages installed.
- [x] Add a POST endpoint compatible with `durableStreamConnection.send`.
- [x] Switch the web chat to `useChat` + `durableStreamConnection`.
- [x] Run `bun run fix`, `bun run check-types`, and `bun run lint`.

## TanStack Durable Agent Review

- Added TanStack AI/Durable Streams packages to the server and web workspaces without removing the existing Vercel AI SDK packages.
- Added an in-memory `@durable-streams/server` startup path for local validation, defaulting to `http://127.0.0.1:4437`.
- Replaced `AgentSession.message` with a TanStack AI `chat()` loop using `createAnthropicChat`, `toolDefinition`, `StreamProcessor`, Restate-journaled model/tool steps, native AG-UI chunk publication, and a final `MESSAGES_SNAPSHOT`.
- Added producer-idempotent stream appends with `Producer-Id`, `Producer-Epoch`, and `Producer-Seq`.
- Added `POST /api/agent-sessions/:sessionId/message` for `durableStreamConnection.send`.
- Replaced the custom web materialization hook with `useChat` + `durableStreamConnection`; the UI now renders TanStack message parts directly.
- Verification passed: `bun run fix`, `bun run check-types`, `bun run lint`, and `git diff --check`.
- Fixed a runtime `RUN_ERROR` caused by Anthropic custom base URLs that already include `/v1`; the TanStack Anthropic adapter uses the Anthropic SDK, which appends the messages path itself.
