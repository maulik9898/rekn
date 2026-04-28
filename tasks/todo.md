# Todo

## Custom Workflow Primitives Research

- [x] Read the current architecture source of truth.
- [x] Inspect existing agent/session/tool implementation points.
- [ ] Agree on the workflow primitive research scope before implementation.
- [ ] Research implementation options for workflow graph execution, loop/wait/approval primitives, and agent runtime integration.
- [ ] Record recommended design, open questions, and phased implementation plan.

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

## Local vs Cloud Architecture Reference

- [x] Review current Fastify/oRPC, Restate, and sandbox boundaries in the repo.
- [x] Review a hybrid desktop/cloud reference app for local/cloud split patterns.
- [x] Document the agreed local vs cloud architecture in `docs/`.
- [x] Record explicit open items and unresolved decisions for follow-up.

## Local vs Cloud Architecture Review

- Added `docs/LOCAL_AND_CLOUD_PRODUCT_SPLIT.md` as the working reference for the agreed product/runtime split.
- Captured the shared model: same chat UX and sandbox-facing tool surface across local and cloud.
- Captured the differing pieces: thread/project metadata storage, auth/secrets source, sharing, and cloud-only automations.
- Captured the preferred host model: web is cloud-only, desktop is hybrid, and local Restate is treated as a sidecar runtime rather than an embedded library.
- Expanded the reference with the v1 identity model: `threadId = sessionId`, separate nullable `sandboxId`, draft-first thread creation, and first-send sandbox provisioning.
- Recorded the four thread modes explicitly: local plain chat, local workspace chat, cloud plain chat, and cloud workspace chat.
- Recorded sandbox reuse rules: same normalized local folder should usually resolve to the same sandbox, while cloud repo/branch may reuse or provision sandboxes explicitly.
- Recorded the preferred transport strategy: Electron adapter for same-machine local desktop access, Fastify/oRPC for cloud, and optional CLI `serve` mode for LAN/private-network reuse.
- Recorded the API split more precisely: `workspace.*` and `threads.*` are shared APIs, desktop shell integrations are separate, and SaaS must not mount desktop-only APIs.
- Added the oRPC multiservice monorepo playground as a reference for contract-first package boundaries and multi-router composition, with an explicit note that it is not a template for Rekn’s local/cloud host split.
- Captured the current-code caveat that the live `Sandbox` Restate object is still narrower than the richer workspace/runtime abstraction described in the sandbox design docs.
- No code verification commands were run because this task only added documentation.

## Durable Streams to oRPC Migration Investigation

- [x] Inspect current Durable Streams client internals and package source availability.
- [x] Inspect current server Fastify stream proxy routes and web consumers.
- [x] Compare Durable Streams resume/reconnect semantics with oRPC event iterator semantics.
- [x] Identify whether oRPC can replace the stream read routes without regressing chat/lifecycle behavior.
- [x] Document frontend impact, server impact, risks, and a safe migration sequence.

## Durable Streams to oRPC Migration Review

- Cloned upstream Durable Streams source to `/tmp/durable-streams`; the installed `@durable-streams/client@0.2.3` package also includes TypeScript source and matches the inspected upstream client structure.
- Durable Streams read semantics are HTTP protocol semantics: `GET ?offset=...&live=sse|long-poll`, `Stream-Next-Offset`, `Stream-Cursor`, `Stream-Up-To-Date`, `Stream-Closed`, plus SSE `data` events followed by `control` events.
- Current web chat depends on those semantics through `apps/web/src/lib/durable-stream-connection.ts`: offset persistence, skip replay, synthetic snapshot on subscribe, SSE resilience, fallback/backoff, and abort composition.
- oRPC `@orpc/server@1.13.14` supports event iterator outputs, SSE transport, `lastEventId` on handlers, and `withEventMeta` / `getEventMeta`; client retry support can resend `Last-Event-ID`.
- oRPC can replace the browser-facing Fastify stream routes, but only if the oRPC handler adapts Durable Streams offsets into oRPC event metadata or explicit payload fields. A direct Durable Streams response proxy cannot be represented as a normal typed oRPC output without losing protocol metadata.
- Prefer streaming Durable Streams batches over oRPC, not individual TanStack chunks. Use the Durable Streams batch offset as the oRPC SSE event id and include the offset in the payload, then flatten the batch inside the TanStack `useChat` connection adapter. This avoids acknowledging a whole Durable Streams batch after only part of it was yielded.
- Safe migration should add oRPC stream procedures alongside existing Fastify routes, switch lifecycle stream first, then chat after the adapter preserves offsets and snapshot behavior.

## oRPC Stream Migration Implementation

- [x] Add typed oRPC stream contracts for agent session and lifecycle Durable Streams batches.
- [x] Implement server oRPC handlers that read Durable Streams and yield batch event iterators.
- [x] Add frontend oRPC stream adapters for chat and lifecycle subscriptions.
- [x] Wire chat and lifecycle consumers to the oRPC stream adapters while keeping old HTTP stream routes/files.
- [x] Run `bun run fix` and `bun run check-types`.
- [x] Record implementation review and any remaining gaps.

## oRPC Stream Migration Implementation Review

- Added oRPC event iterator contracts for `subscribeAgentSessionStream` and `subscribeLifecycleStream`.
- Added shared Durable Streams batch metadata schemas so stream events carry `offset`, `cursor`, `upToDate`, and `streamClosed`.
- Added `apps/server/src/durable-streams/orpc-batches.ts` to read Durable Streams server-side and yield oRPC event iterator batches with the Durable Streams offset as oRPC event metadata.
- Added frontend oRPC batch adapters for chat and lifecycle streams. Chat still processes replay/snapshot/skip semantics before yielding TanStack chunks to `useChat`.
- Wired chat and lifecycle subscriptions to oRPC stream adapters behind local constants while leaving existing HTTP stream route/proxy code available.
- Verification: `bun x ultracite check` passed for the 10 changed stream/contract files.
- Verification: `bun run check-types` in `apps/server` passed.
- Verification caveat: root `bun run check-types` still fails in existing web files `src/components/ai-elements/prompt-input.tsx` and `src/components/ui/spinner.tsx`; no new stream migration files were reported.
- Verification caveat: root `bun run lint` still fails in existing `.agents/skills/mastra/scripts/provider-registry.mjs`; targeted lint for changed files passed.

## AG-UI Realtime Session Streaming

- [x] Add Restate pub/sub service and helpers for agent session and lifecycle topics.
- [x] Add `getAgentSessionSnapshot` contracts and VO state for active-run drafts.
- [x] Publish raw AG-UI `StreamChunk` events through Restate pub/sub.
- [x] Switch oRPC stream contracts/handlers from Durable Stream batches to raw events.
- [x] Switch frontend `useChat` to snapshot + raw AG-UI subscribe adapter.
- [x] Convert status realtime updates to Restate pub/sub while keeping VO status queries as source of truth.
- [x] Run type/lint verification and record results.

## AG-UI Realtime Session Streaming Review

- Added `RealtimePubsub` Restate service, topic helpers, and an oRPC pull bridge that yields raw AG-UI/lifecycle payloads with event IDs in oRPC metadata.
- Added `getAgentSessionSnapshot` and active-run VO state with draft messages, run metadata, status, errors, and a monotonic version.
- Reworked the agent loop to process chunks with `StreamProcessor`, publish raw `StreamChunk` values, persist drafts on boundaries/throttle, and promote drafts to committed messages only on successful turns.
- Replaced Durable Stream batch contracts for active chat/lifecycle subscriptions with raw event iterators while leaving legacy Durable Stream schemas/files in place for follow-up cleanup.
- Switched the web chat hook to snapshot initialization, a raw AG-UI oRPC connection adapter, and snapshot repair on subscription retry.
- Updated `docs/ARCHITECTURE.md` so VO snapshots are the correctness mechanism and Restate pub/sub is only live fanout.
- Verification passed: targeted Ultracite check for changed streaming files, `bun run --filter './apps/server' check-types`, and `bunx tsc -p packages/contracts/tsconfig.json --noEmit`.
- Verification caveat: `bun run --filter './apps/web' check-types` still fails in existing unrelated `prompt-input.tsx` and `spinner.tsx` type errors; no new AG-UI streaming files were reported.

## AG-UI Realtime Stream Runtime Fix

- [x] Reproduce the missing live stream against local `stream-orpc` with `curl -N`.
- [x] Compare the local implementation with the Restate streaming response docs and `restatedev/ai-examples` Vercel AI app.
- [x] Move agent chunk fanout to `@restatedev/pubsub-client` using Restate ingress and stable idempotency keys.
- [x] Await each pub/sub publish to preserve AG-UI chunk order.
- [x] Remove nondeterministic `Date.now()`/`new Date()` state writes from the draft persistence path.
- [x] Verify a fresh session streams ordered chunks, commits final messages, and returns an idle snapshot.

## AG-UI Realtime Stream Runtime Fix Review

- Root cause 1: the first Restate pub/sub implementation called the pub/sub VO request/response path from inside `AgentSession.message`; the agent invocation could emit an initial event and then stall/replay instead of advancing the durable turn.
- Root cause 2: switching to fire-and-forget ingress publishing fixed the stall but allowed chunk reordering. The publisher now awaits `@restatedev/pubsub-client` `publish(...)` with idempotency keys shaped as `${sessionId}:${turnEpoch}:${seq}`.
- Root cause 3: `StreamProcessor` stamped assistant messages with `new Date()` before draft state writes. Restate replay then saw a different `createdAt` value at the same `ctx.set("activeRun", ...)` journal index. Draft/final VO messages now strip volatile `createdAt`, and user echo chunk timestamps use `ctx.date.now()`.
- Added a compatibility guard so buffered LLM calls always include `RUN_FINISHED`; this keeps TanStack `chat()` termination behavior explicit when provider streams omit the final event.
- Runtime verification passed with `codex-live-test-6`: stream emitted ordered `TEXT_MESSAGE_*`, `RUN_STARTED`, `RUN_FINISHED`, and `CUSTOM turn:status finished` events; `getAgentSessionSnapshot` returned committed user/assistant messages, `status: "idle"`, `streamOffset: "16"`, and no `activeRun`.
- Reconnect smoke check passed: subscribing from `offset=16` returned only heartbeats and no duplicate historical chunks.
- Web smoke check passed: `http://localhost:3001/` returned `200 text/html`.

## AG-UI Tool-Call Replay Recovery

- [x] Inspect Docker Restate invocations for `AgentSession/session-41a448c4`.
- [x] Identify the replay mismatch source in the active-run draft state.
- [x] Add deterministic `TOOL_CALL_START.parentMessageId` normalization before `StreamProcessor` state materialization.
- [x] Re-register the Restate deployment so new invocations use the deterministic handler.
- [x] Verify a fresh tool-call session streams and commits successfully.
- [x] Kill the poisoned `session-41a448c4` invocation and patch VO state out of `running`.
- [x] Record the replay lesson.

## AG-UI Tool-Call Replay Recovery Review

- Root cause 4: tool-call-only assistant chunks did not always carry a `parentMessageId`. `StreamProcessor` synthesized a parent assistant message id, and that generated id differed during replay, causing RT0016 at `ctx.set("activeRun")`.
- Added a deterministic chunk normalizer that assigns a stable assistant parent id from `turnEpoch` and `runId` before processing and publishing `TOOL_CALL_START`.
- Re-registered the Restate deployment in Docker; new `AgentSession` handlers are on revision 33.
- Verified fresh tool-call streaming with `codex-tool-test-1`: `TOOL_CALL_START/ARGS/END`, tool result, final text, and `turn:status finished` streamed in order; snapshot committed user and assistant messages and returned `status: "idle"`.
- Recovered `session-41a448c4`: killed poisoned invocation `inv_16Iz8UcSIGBP2gjibd8d44K9idm2rGDst3`, patched `activeRun.status` to `failed`, set `turnActive` false, set `lastStatus` error, and preserved the two draft messages for UI visibility.

## Frontend Tool Output Snapshot Repair

- [x] Inspect `sub_6a4d22d1e1fdbf56` snapshot for the last five tool calls.
- [x] Confirm the backend has completed outputs for the last five rollDice calls.
- [x] Identify the frontend stale-state path after terminal stream events.
- [x] Add terminal snapshot repair to `useAgentSession`.
- [x] Stop using `chat.sessionGenerating` as the displayed turn-active source for long-lived subscriptions.
- [x] Run targeted frontend lint/type checks and record results.

## Frontend Tool Output Snapshot Repair Review

- `sub_6a4d22d1e1fdbf56` is complete in backend state: the last five `rollDice` tool-call parts have `state: "input-complete"` and attached `output` totals 4, 9, 4, 4, and 4.
- Root cause 5: the frontend only repaired from `getAgentSessionSnapshot` on initial load or subscription retry. If live stream application missed final tool output state, the UI could keep stale orange tool cards even though the VO snapshot was correct.
- Added a terminal repair path: on `RUN_FINISHED`, `RUN_ERROR`, or `CUSTOM turn:status finished`, the hook refetches `getAgentSessionSnapshot`, replaces `useChat` messages, updates cached messages, and retries briefly until the snapshot is no longer running.
- Changed displayed `turnActive` to use the hook's VO/live-terminal state rather than `chat.sessionGenerating`, because the subscription is intentionally long-lived and `sessionGenerating` can remain true after durable completion.
- Verification passed: targeted Ultracite check for `apps/web/src/hooks/use-agent-session.ts`, `bun run --filter './apps/server' check-types`, and snapshot inspection for `sub_6a4d22d1e1fdbf56`.
- Verification caveat: `bun run --filter './apps/web' check-types` still fails in existing unrelated `prompt-input.tsx` and `spinner.tsx` errors; no `use-agent-session.ts` errors remain.

## AG-UI Text Content Coalescing

- [x] Add a backend publisher wrapper that merges consecutive `TEXT_MESSAGE_CONTENT` chunks per message before pub/sub publish.
- [x] Keep raw chunks flowing through `StreamProcessor` so draft/final state stays unchanged.
- [x] Verify server typecheck and targeted lint.
- [x] Re-register the Restate deployment after handler code changes.
- [x] Verify a fresh text session publishes a single assistant `TEXT_MESSAGE_CONTENT` chunk.

## AG-UI Text Content Coalescing Review

- Added a coalescing publisher wrapper in `agent-loop.ts`: consecutive `TEXT_MESSAGE_CONTENT` chunks for the same `messageId` are merged and published as one chunk before the next non-content event.
- `StreamProcessor.processChunk()` still receives the original raw chunks, so draft and committed VO message state remain unchanged.
- Re-registered local Docker Restate deployment; `AgentSession` moved from revision 33 to 34.
- Runtime verification with `codex-coalesce-text-1` passed: the assistant response published exactly one `TEXT_MESSAGE_CONTENT` chunk followed by `TEXT_MESSAGE_END`, `RUN_FINISHED`, and `turn:status finished`.
- Verification passed: `bun x ultracite check apps/server/src/agent/lib/agent-loop.ts tasks/todo.md` and `bun run --filter './apps/server' check-types`.

## AG-UI Frontend Offset and Terminal Repair

- [x] Reproduce/inspect the local UI with Browser Use.
- [x] Store oRPC AG-UI event IDs as the live session stream offset.
- [x] Resume subscriptions from the newest known offset instead of replaying already-applied chunks.
- [x] Deduplicate terminal snapshot repair so one finished turn cannot cause repeated snapshot refetches.
- [x] Render completed tool calls from streamed `tool-result` parts if the paired `tool-call.output` is stale.
- [x] Run targeted frontend checks and record results.

## AG-UI Frontend Offset and Terminal Repair Review

- Root cause 6: the raw oRPC AG-UI connection ignored event metadata, so reconnects resumed from the stale snapshot offset and could replay already-applied chunks. The adapter now reads `getEventMeta(chunk).id` and advances the per-session offset cache before yielding each chunk to `useChat`.
- Root cause 7: terminal repair ran on every `RUN_FINISHED`, but tool runs can emit multiple model-run finish events before the application turn is actually committed. The hook now only repairs on `RUN_ERROR` or app-level `CUSTOM turn:status finished`, and de-dupes by terminal offset/in-flight timer.
- Root cause 8: the live UI can have a completed `tool-result` part while the paired `tool-call.output` has not been reflected yet. `MessageRow` now uses the result part as a render-only fallback so completed tools turn green without waiting for a snapshot.
- Browser Use smoke test passed with `codex-offset-ui-1`: a fresh d10 tool prompt completed, the tool card rendered green, and the session returned to ready.
- Verification passed: targeted Ultracite check for `use-agent-session.ts`, `orpc-ag-ui-connection.ts`, `message-row.tsx`, and `session-cache.ts`.
- Verification caveat: `bun run --filter './apps/web' check-types` still fails only in existing unrelated `prompt-input.tsx` and `spinner.tsx` errors.

## Long Subagent Stream Smoke Tests

- [x] Run a reduced blocking subagent prompt in a fresh browser session.
- [x] Run a reduced async subagent prompt in the same fresh browser session.
- [x] Inspect Restate `AgentSession` and `RealtimePubsub` invocation health after the tests.
- [x] Record UI/runtime results.

## Long Subagent Stream Smoke Tests Review

- The first reduced session `codex-reduced-stress-mod55f7p` completed in the UI but produced one new `AgentSession` backing-off child (`sub_be00348118b29a71`) before the server offset persistence fix.
- Root cause 9: `AgentSession.message` persisted `streamOffset` to VO state on every published AG-UI chunk. Under subagent tool traffic, those state writes could interleave with tool `ctx.run(...)` calls and poison Restate replay.
- Changed the agent-loop `onStreamOffset` callback to keep the offset local during the active turn; the offset is persisted at the deterministic terminal publisher instead.
- Re-registered local Docker Restate deployment; `AgentSession` moved from revision 36 to 37.
- Fresh reduced session `codex-reduced-fix-s6d7go` completed: one blocking subagent and one async subagent both completed successfully, the root returned ready, and both child `AgentSession` invocations completed with success.
- `RealtimePubsub` had zero backing-off invocations after the fresh test. Existing backing-off rows are old poisoned invocations from prior revisions and were not killed in this pass.

## Chat Remount Snapshot Flicker

- [x] Inspect browser runtime logs and current session DOM with Browser Use.
- [x] Identify why navigating away and back can briefly render partial tool-call state.
- [x] Restore cached message hydration on `useAgentSession` remount.
- [x] Guard snapshot application by stream offset so stale snapshots cannot overwrite newer live/cache state.
- [x] Verify by switching away from and back to an active/completed session.
- [x] Run targeted checks and record results.

## Chat Remount Snapshot Flicker Review

- Root cause 10: `useAgentSession` wrote `chat.messages` to the per-session cache on unmount but no longer read that cache when remounting after the snapshot migration.
- Restored cached message hydration when the cache is ahead of the snapshot offset, or when the snapshot has no messages.
- Added a snapshot-application guard so a React Query snapshot cannot replace chat messages if its `streamOffset` is behind the latest live/cache offset.
- Browser Use SPA navigation verification passed: switching from `codex-reduced-stress-mod55f7p` into a subagent and back immediately rendered the user prompt, root spawn cards, and result text without a tool-only interim state.
- Browser Use confirmed the plugin exposes console logs, not a full Chrome DevTools Network panel. The available logs showed old lifecycle stream `network error` entries and HMR hook-order errors, but no new browser warnings during the fresh reduced test window.
- Verification passed: targeted Ultracite check for `use-agent-session.ts`, `agent-session.ts`, and `tasks/todo.md`; `bun run --filter './apps/server' check-types`.
- Verification caveat: `bun run --filter './apps/web' check-types` still fails only in existing unrelated `prompt-input.tsx` and `spinner.tsx` errors.

## Local Restate Failed Invocation Cleanup

- [x] Kill all `AgentSession` invocations in `backing-off`.
- [x] Patch affected session VO state to `turnActive: false`, `lastStatus: error`, and `activeRun.status: failed`.
- [x] Kill remaining non-completed old stress-tree `AgentSession` invocations.
- [x] Inspect `RealtimePubsub` invocations and distinguish active long-poll `pull` rows from failures.
- [x] Verify `AgentSession` and `RealtimePubsub` have zero `backing-off` invocations.

## Local Restate Failed Invocation Cleanup Review

- Killed 20 backing-off `AgentSession/message` invocations from the old journal-mismatch runs and patched their session state to failed/error.
- Killed the remaining non-completed old stress-tree parent invocation and patched `sub_ac5e23d3f3ff12f9` to failed/error.
- Verified `docker exec rekn-restate-1 restate invocations list --service AgentSession` returns `0/0`.
- Verified `AgentSession` and `RealtimePubsub` both return `0/0` for `--status backing-off`.
- `RealtimePubsub` still shows suspended `pull` invocations while the browser is open; those are active long-poll subscriptions and will immediately reappear if killed until the tab disconnects.

## Completed Session Replay Flicker

- [x] Inspect committed root/child snapshots for `codex-reduced-fix-s6d7go`.
- [x] Identify why reopening a completed subagent briefly replays old running tool cards.
- [x] Subscribe completed committed sessions from the pub/sub tail instead of a stored historical offset.
- [x] Coalesce `TOOL_CALL_ARGS` deltas before pub/sub publish, matching text content coalescing.
- [x] Run targeted server/web checks.
- [x] Re-register the local Restate deployment after handler changes.
- [x] Verify completed session refresh/reopen behavior with Browser Use.

## Completed Session Replay Flicker Review

- Root cause 11: completed sessions still resumed the live pub/sub stream from a stored historical offset. The authoritative snapshot was correct, but replayed retained `TOOL_CALL_*` events could temporarily render old running cards before the final committed message state won.
- Completed committed snapshots now ignore cached/snapshot offsets for the live subscription and subscribe from the pub/sub tail. Snapshot messages remain the initial UI state, so reopening a finished root or subagent does not replay old tool-call events.
- Added `TOOL_CALL_ARGS` coalescing to the backend publisher wrapper. Consecutive argument deltas for the same `toolCallId` are merged and published once before `TOOL_CALL_END`, matching the text-content coalescing behavior.
- Idle completed sessions now show `ready` even when the long-lived tail subscription is waiting for future events.
- Browser Use verification passed: refreshing `sub_55b2136016cd7a55`, reopening `codex-reduced-fix-s6d7go`, and switching to `sub_b92123db388a0a4f` rendered final messages and completed tool cards immediately with no `running` or `streaming` state.
- Re-registered local Docker Restate deployment; `AgentSession` moved from revision 37 to 38, `RealtimePubsub` from 7 to 8, and `Sandbox` from 9 to 10.
- Verification passed: targeted Ultracite check for `agent-loop.ts`, `use-agent-session.ts`, `routes/index.tsx`, and `tasks/todo.md`; `bun run --filter './apps/server' check-types`; `RealtimePubsub` has zero backing-off invocations.
- Verification caveat: `bun run --filter './apps/web' check-types` still fails only in existing unrelated `prompt-input.tsx` and `spinner.tsx` errors. `AgentSession` still has old poisoned backing-off invocations from earlier stress-test revisions; they were not killed in this pass.

## Agent State and Streaming Cleanup Plan

- [ ] Phase 0: add characterization tests for current behavior before moving code.
- [x] Add `activeRun.draftOffset` and make active-session reconnect start from that draft checkpoint.
- [x] Phase 1: extract pure AG-UI helpers from `agent-loop.ts` without behavior changes.
- [ ] Phase 2: extract session state reducer helpers from `agent-session.ts` without behavior changes.
- [ ] Phase 3: split Restate VO orchestration from turn runtime execution.
- [ ] Phase 4: consolidate realtime pub/sub publishing and oRPC bridge boundaries.
- [x] Phase 5: simplify the frontend session hook into snapshot, stream subscription, and send-message subhooks.
- [ ] Phase 6: remove legacy Durable Streams code paths only after parity tests pass.
- [ ] Phase 7: update architecture docs and lessons with the final invariants.

## Agent State and Streaming Cleanup Plan Review

- Goal: keep the exact behavior achieved this session, but make it production maintainable: snapshot is correctness, pub/sub is live paint, no token-level streaming, no stream replay as repair, and seamless chat switching.
- Core invariant: `AgentSession` VO owns committed messages, active-run drafts, status, version, and terminal state. Pub/sub never owns history.
- Core invariant: completed committed snapshots subscribe from pub/sub tail; active snapshots may resume from the latest active offset.
- Core invariant: Restate state writes happen only at deterministic semantic boundaries, never per AG-UI chunk.
- Core invariant: assistant text is not a live correctness path. Message content comes from `activeRun.draftMessages`/committed snapshots; pub/sub stays for user echo, tool lifecycle, run lifecycle, and turn status.
- Core invariant: `TOOL_CALL_ARGS` is coalesced before live fanout.
- Core invariant: frontend render source is `snapshot.activeRun?.draftMessages ?? snapshot.messages`, then live AG-UI deltas only improve responsiveness until the next snapshot repair.
- Implemented `activeRun.draftOffset` as the saved-stream checkpoint for active drafts. Active sessions now initialize from `draftMessages` and subscribe from `draftOffset`; completed sessions still subscribe from pub/sub tail.
- Reduced the public `useAgentSession` hook to a small facade and moved stream/cache/resync policy into `useAgentSessionChat` plus pure helpers in `agent-session-chat-policy.ts`.
- Simplified terminal repair to one delayed snapshot refetch on the app-level terminal status instead of repeated end-of-stream polling.
- Simplified frontend cache semantics: cached messages are now only a warm-start when the snapshot has no messages, and cached stream offsets are no longer used by the active chat path. Subscription offsets come only from the current snapshot/draft.
- Stopped publishing assistant/tool `TEXT_MESSAGE_*` chunks to the live AG-UI stream. The server still processes them into VO draft/final messages, but frontend assistant text now arrives from snapshot repair instead of live text deltas.
- Added `plans/agent-session-streaming-cleanup.md` as the stable cleanup plan and removal checklist.
- Extracted AG-UI protocol/state helpers into `apps/server/src/agent/lib/ag-ui/state.ts`.
- Extracted live fanout policy into `apps/server/src/agent/lib/ag-ui/live-publisher.ts`, keeping `agent-loop.ts` focused on turn orchestration.
- Subagent review found one possible missing terminal `turn:status finished` event in `agent-loop.ts`; verified this is intentionally published by `AgentSession.message` after terminal state handling in its `finally` block.
- Review cleanup pass fixed a stale `draftOffset` bug where flushing pending `TOOL_CALL_ARGS` before skipped assistant/tool text could publish an event but return no offset to the loop.
- Simplified the pub/sub publisher to a push-only contract and removed dead no-op `flush`/`detach` lifecycle methods.
- Removed unused public exports from the loop/publisher extraction and updated the plan to reference the actual `ag-ui/` folder structure.
- Removed the no-op lifecycle stream ensure path from the turn handler, oRPC contract/router, frontend provider preflight, and lifecycle helper.
- Fixed the pub/sub retry sleep helper so abort listeners are removed when the timer wins.
- Serialized mutating sandbox handlers (`writeFile`, `mkdir`, `deleteFile`, `exec`) with exclusive Restate handlers and wrapped their side effects in `ctx.run`.
- Removed unused `@mastra/daytona` from `apps/server` dependencies.
- Replaced the render-layer tool-result fallback's local mirrored type with the existing TanStack message part union.
- Deferred one broader review finding for separate work: evaluating whether sandbox workspace handles should be cached/reused instead of opened per operation.
- Re-registered local Docker Restate deployment after the latest backend change; `AgentSession` moved from revision 40 to 41, `RealtimePubsub` from 10 to 11, and `Sandbox` from 12 to 13.
- Verification passed: targeted Ultracite check for changed server/web files, `bun run --cwd apps/server check-types`, and `bunx tsc -p packages/contracts/tsconfig.json --noEmit`.
- Verification passed for the cleanup extraction: `bun x ultracite check apps/server/src/agent/lib/agent-loop.ts apps/server/src/agent/lib/ag-ui/state.ts apps/server/src/agent/lib/ag-ui/live-publisher.ts plans/agent-session-streaming-cleanup.md` and `bun run --cwd apps/server check-types`.
- Verification passed for the review cleanup: targeted Ultracite check for touched cleanup files, `bun run --cwd apps/server check-types`, and `bunx tsc -p packages/contracts/tsconfig.json --noEmit`.
- Verification caveat: `bun run --cwd apps/web check-types` still fails only in existing unrelated `prompt-input.tsx` and `spinner.tsx` errors.
- Verification caveat: `bun run --cwd apps/web check-types` still fails only in existing unrelated `prompt-input.tsx` and `spinner.tsx` errors.

## Remove After Draft Offset Path Is Verified

- [ ] Fix incomplete provider tool-call streams getting journaled as successful `RUN_FINISHED(tool_calls)` and causing infinite Restate retries. See `issues/005-incomplete-tool-call-stream-retry-loop.md`.
- [ ] Remove fallback use of session-level `snapshot.streamOffset` for legacy active-run snapshots once all active runs include `activeRun.draftOffset`.
- [x] Remove cached-offset heuristics that compare local cache to snapshot stream offsets once draft-offset stitching is covered by tests.
- [ ] Remove old Durable Streams chat adapters and routes: `durable-stream-connection.ts`, `orpc-durable-stream-connection.ts`, `agent-session-stream.ts`, and unused Durable Streams batch bridge code.
- [x] Remove old `getAgentSessionHistory` usage and eventually the contract/procedure if no debug tooling depends on it.
- [ ] Remove synthetic snapshot/replay repair concepts from docs after the snapshot-plus-draft-offset model is documented.
- [ ] Remove old poisoned local Restate invocations only as an operator cleanup task, not as part of the code refactor.
- [ ] Consider removing the local message cache once draft-offset reconnect behavior has browser coverage for active turns and chat switching.
- [ ] Remove legacy offset APIs from `session-cache.ts` after old Durable Streams adapters are deleted.
- [ ] Remove backend text-content coalescing references/docs now that assistant text chunks are not live-published.

## Agent Session Dead Code Cleanup

- [x] Confirm legacy Durable Streams files are already deleted and no code imports them.
- [x] Remove unused `getAgentSessionHistory` contract, router handler, and VO shared handler.
- [x] Remove direct package dependencies left over from abandoned AG-UI compacting, Anthropic adapter, QuickJS isolate, and TanStack DB paths.
- [x] Refresh the lockfile.
- [x] Run targeted server/contracts verification.

## Agent Session Dead Code Cleanup Review

- Removed the unused `getAgentSessionHistory` API path from contracts, server router, and `AgentSession` VO handlers. Current UI and debug tooling use `getAgentSessionSnapshot` plus live pub/sub instead.
- Removed direct dependencies no active source imports: `@ag-ui/client`, `@tanstack/ai-anthropic`, `@tanstack/ai-isolate-quickjs`, and `@tanstack/db`.
- Left the `@ag-ui/client` warning comments in `tanstack-durable-chat.ts` because they document a real StreamProcessor ordering bug and are not executable code.
- Verification passed: targeted Ultracite check for touched source/package files, `bun run --cwd apps/server check-types`, and `bunx tsc -p packages/contracts/tsconfig.json --noEmit`.

## Realtime Pubsub Idle Pull Cleanup

- [x] Keep the package `createPubsubObject` implementation for `RealtimePubsub`.
- [x] Treat Restate idle `pull` 408s as quiet frontend retry events.
- [x] Keep stale/invalid offset handling as a real error so clients can resync from tail.
- [x] Verify frontend stream retry handling and server type safety.

## Realtime Pubsub Idle Pull Cleanup Review

- Reverted the local custom `RealtimePubsub` object; the service is back to `createPubsubObject(REALTIME_PUBSUB.name, {})`.
- Added a shared web helper that detects Restate idle `pull` timeout errors across common oRPC/error shapes.
- Chat subscriptions now quietly retry idle `pull` 408s without warning logs or snapshot resync churn.
- Lifecycle subscriptions now quietly retry idle `pull` 408s without treating them as stream failures.
- The stream debug panel now retries subscriptions with the last seen event offset and suppresses idle timeout warnings.
- Verification passed: targeted Ultracite check for touched server/web files and `bun run --cwd apps/server check-types`.
- Verification caveat: `bun run --cwd apps/web check-types` still fails only in existing unrelated `prompt-input.tsx` and `spinner.tsx` errors.

## Code Mode Custom Event Replay Fix

- [x] Identify why `code_mode:execution_started` can shift to `TOOL_CALL_END` during Restate replay.
- [x] Skip volatile `code_mode:*` `CUSTOM` events in the live AG-UI pub/sub fanout.
- [x] Keep durable tool lifecycle events (`TOOL_CALL_START` / `TOOL_CALL_END`) and app status events unchanged.
- [x] Verify targeted formatting/lint and server type safety.

## Code Mode Custom Event Replay Fix Review

- Root cause 12: `@tanstack/ai-code-mode` emits `code_mode:*` custom progress events from inside the `execute_typescript` tool body. That body is wrapped in `ctx.run`, so replay returns the cached tool result and those inner progress events do not re-emit.
- The live fanout now drops `CUSTOM` events whose `name` starts with `code_mode:` before they become Restate one-way pub/sub sends.
- Final tool correctness is preserved through `TOOL_CALL_END`, draft/final VO messages, snapshots, and `turn:status`; only volatile code-mode progress/debug events are removed from live pub/sub.
- Verification passed: targeted Ultracite check for touched server/web files and `bun run --cwd apps/server check-types`.
- Verification caveat: existing poisoned invocations with the old `code_mode:*` send already journaled may still need operator cleanup.

## Same-Session Send Unlock Fix

- [x] Reproduce a same-session send from the web UI using Browser Use.
- [x] Confirm the new user message reaches the UI and Restate on the current local session.
- [x] Identify why some prior turns can leave TanStack `useChat` request-local loading stuck.
- [x] Preserve AG-UI run lifecycle events in the compact live publisher.
- [x] Run targeted checks and record results.

## Same-Session Send Unlock Fix Review

- Browser Use against `http://localhost:3001/?session=demo` confirmed a new same-session message is accepted, committed by Restate, and rendered back in the UI.
- Root cause 13: the compact live publisher dropped `RUN_STARTED` and `RUN_FINISHED`. For text turns the client often unlocks on `TEXT_MESSAGE_END`, but tool-heavy or non-text terminal paths can rely on `RUN_FINISHED`; if it is missing, `ChatClient.isLoading` can stay true and later `sendMessage(...)` returns before appending/sending the user message.
- Simplified `createCompactAgUiEmitter`: it still batches text content, skips `TOOL_CALL_ARGS`, and drops volatile `code_mode:*` custom progress, but now passes through all other AG-UI chunks including `RUN_STARTED` and `RUN_FINISHED`.
- Browser Use verification passed after page reload: two additional same-session sends on `demo` both rendered user and assistant messages, and the browser console had no warnings/errors.
- Verification passed: targeted Ultracite check for `compact-emitter.ts` and `bun run --cwd apps/server check-types`.
