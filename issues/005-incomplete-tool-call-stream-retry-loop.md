# Issue 005 - Incomplete tool-call argument stream causes infinite Restate retry

## Status

Open. RCA captured on 2026-04-26.

## Symptom

Session `sub_e3ed70b6d0e08a3e` failed with:

```text
[500 Internal] Failed to parse tool arguments as JSON: {"dueAt":"2026-04-26T11:43:06-03:
```

Restate invocation:

```text
inv_1hzQircQTTRQ2VfiQpz812wbTFzH7zGHkZ
AgentSession/sub_e3ed70b6d0e08a3e/message
```

The invocation entered `backing-off` and kept retrying with the same error.

## RCA

The provider/proxy stream ended in the middle of a tool-call argument payload for `createReminder`.

Restate journal evidence from `llm:3` showed the tool args deltas joined to exactly:

```json
{"dueAt":"2026-04-26T11:43:06-03:
```

There was a `TOOL_CALL_START` for `createReminder`, followed by partial `TOOL_CALL_ARGS`, but no `TOOL_CALL_END`.

Despite that, the durable adapter produced a successful `RUN_FINISHED` with `finishReason: "tool_calls"`. TanStack AI then attempted to execute the tool, reached `JSON.parse(argsStr)` in `@tanstack/ai/src/activities/chat/tools/tool-calls.ts`, and threw before the tool implementation ran.

Retries do not repair this because the malformed LLM chunk array was already persisted by `ctx.run("llm:3")`. Restate replays that journaled success on each retry instead of calling the model again.

## Contributing Code Path

`apps/server/src/agent/lib/tanstack-durable-chat.ts` has `ensureRunFinishedChunk()`, which synthesizes `RUN_FINISHED` when the adapter stream does not provide one.

That fallback is unsafe when any tool call has started but has not produced a matching `TOOL_CALL_END`.

## Likely Upstream Trigger

Current model config routes OpenAI-compatible calls through:

```text
ANTHROPIC_BASE_URL=https://clewdr-production.up.railway.app/codex/v1
model=gpt-5.4-mini
```

The stream likely terminated without `response.function_call_arguments.done`, `response.completed`, or an error event.

## Fix Direction

Do not synthesize `RUN_FINISHED(tool_calls)` if the buffered chunks contain a started tool call without a matching `TOOL_CALL_END`.

Options:

- Throw before journaling `llm:<index>` success so Restate retries the LLM call, not the malformed cached result.
- Convert malformed provider streams into an explicit terminal/recoverable model error instead of entering tool execution.
- Add a guard in the durable adapter that validates tool-call stream completeness before returning buffered chunks from `ctx.run`.
- Consider classifying TanStack JSON parse failures for malformed model arguments as non-retryable at the Restate handler boundary, or force a fresh LLM step rather than replaying the same bad journal.

## Useful Commands

```bash
docker exec rekn-restate-1 restate invocations describe inv_1hzQircQTTRQ2VfiQpz812wbTFzH7zGHkZ --time-format iso8601
docker exec rekn-restate-1 restate sql --json "select index, entry_type, name, entry_json from sys_journal where id = 'inv_1hzQircQTTRQ2VfiQpz812wbTFzH7zGHkZ' and index in (143, 144)"
docker logs --tail 200 rekn-restate-1
```
