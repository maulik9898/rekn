# Agent Session Streaming Cleanup Plan

## Goal

Keep the behavior achieved by the AG-UI realtime work, but make the code easier to reason about, test, and extend.

The target architecture is intentionally simple:

- `AgentSession` VO state is the source of truth for committed messages, active-run draft messages, running status, errors, version, and draft stream checkpoint.
- Restate pub/sub is only live fanout. It is not history and is not a correctness dependency.
- The frontend starts from `getAgentSessionSnapshot`, renders `activeRun.draftMessages ?? messages`, then subscribes from the draft checkpoint only when there is an active draft.
- Completed sessions subscribe from the pub/sub tail to avoid replay flicker.
- No token-level assistant text streaming. Assistant text arrives through VO draft/final snapshots; live stream is for user echo, tool lifecycle, run lifecycle, and app turn status.
- Restate state writes happen at deterministic semantic checkpoints, not for every chunk.

## Non-Goals

- No new product behavior.
- No provider token streaming.
- No database transcript table in this pass.
- No broad UI redesign.
- No Durable Streams removal until parity is verified.

## Phase 1: Agent Loop Extraction

Make `agent-loop.ts` read as orchestration, not policy.

- Extract pure AG-UI message/chunk normalization helpers into `ag-ui/state.ts`.
- Extract live fanout policy into `ag-ui/live-publisher.ts`.
- Keep ordering unchanged: process every raw chunk into `StreamProcessor`, publish only allowed live chunks, flush before saving a draft checkpoint.
- Keep `draftOffset` semantics unchanged: it records the offset after the last flushed live event included in the persisted draft.

## Phase 2: Draft Checkpoint Boundary

Move draft checkpoint decisions into a small helper.

- Name the semantic checkpoint boundaries in one place.
- Keep the current throttle and forced-boundary behavior.
- Make it obvious that checkpointing flushes live events before writing VO state.

## Phase 3: AgentSession VO State Helpers

Make `agent-session.ts` mostly handler wiring.

- Extract state read/write helpers for committed messages, active run, version, status, and errors.
- Keep Restate calls deterministic and ordered.
- Avoid hiding durable operations behind abstractions that make journal order hard to audit.

## Phase 4: Frontend Hook Cleanup

Keep the public hook small and split by responsibility.

- Snapshot loading policy: compute initial render messages and subscribe offset from the latest snapshot.
- Stream adapter policy: subscribe, yield raw AG-UI chunks, and send messages.
- Repair policy: one app-level terminal repair, no repeated end-of-stream snapshot loops.
- Cache policy: warm-start only, never correctness.

## Phase 5: Tests and Characterization

Add tests around behavior before deleting legacy code.

- Active session snapshot returns draft messages plus `draftOffset`.
- Active reconnect starts from `draftOffset` and does not duplicate tool cards or user messages.
- Completed session opens from snapshot and subscribes from tail.
- Failed turn keeps committed messages unchanged and exposes failed draft.
- Tool args are coalesced in live fanout.
- Assistant text chunks are not live-published but still appear in draft/final snapshots.

## Phase 6: Legacy Removal

Remove only after Phase 5 is green.

- Durable Streams browser adapters and batch schemas.
- Old Fastify Durable Streams proxy routes.
- `getAgentSessionHistory` if no debug tool still needs it.
- Synthetic snapshot/replay repair code and docs.
- Cache offset APIs that existed only for Durable Streams replay.
- Text-content coalescing docs/code paths that are obsolete after assistant text is not live-published.

## Review Checklist

- Does each file have one reason to change?
- Can a future maintainer see whether data comes from snapshot state or live fanout?
- Are Restate durable operations still easy to audit in order?
- Are offsets used only as resume checkpoints, not as a second source of truth?
- Are frontend caches treated as performance-only?
- Did verification cover server typecheck and targeted lint for touched files?
