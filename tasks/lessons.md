# Lessons

- Keep AI agent definitions decoupled from Restate by passing small capability interfaces, such as `AgentRuntime`, instead of infrastructure contexts.
- Put model creation behind a helper so Restate handlers orchestrate work without owning provider/model construction.
- Use `URL` primitives for URL construction instead of string concatenation, especially for service base URLs that may or may not include a trailing slash.
- Inside Restate handlers, use deterministic Restate APIs such as `ctx.date.toJSON()` instead of `new Date()` so replay stays consistent.
- When proxying third-party streams through Fastify, do not forward upstream `access-control-*` headers; the app server must own browser-facing CORS headers.
- Do not put one Restate context operation per streamed token/chunk unless the chunk boundaries are guaranteed to replay identically; use Durable Streams producer idempotency for replay-safe live stream fan-out.
- Do not use `stream-seq` as a per-turn counter on a long-lived session stream. It is a global monotonic writer coordination header and will reject lower values after older data exists.
- When validating exploratory architecture docs, separate "does this match the current POC runtime" from "is this target design viable." Current-code mismatch is useful context, not automatically a blocker.
- When switching provider SDKs, normalize custom base URLs to the new SDK's expected root. A base URL that worked for one SDK may already include `/v1`, while another SDK appends `/v1/messages` itself.
