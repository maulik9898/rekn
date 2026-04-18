// Restate handler timeouts for the AgentSession Virtual Object.
// Tuning one may require tuning others — see relationships below.

// Max gap between journal entries (ctx.run, ctx.get, ctx.set, etc.)
// before Restate considers the handler stuck and retries.
// Must accommodate slow LLM calls with extended thinking.
export const HANDLER_INACTIVITY_TIMEOUT = { minutes: 15 } as const;

// Graceful shutdown window after Restate sends an abort signal.
// Allows flushing partial results to the durable stream.
export const HANDLER_ABORT_TIMEOUT = { minutes: 5 } as const;

// Max time a parent agent waits for all blocking subagents to complete.
// Must be > HANDLER_INACTIVITY_TIMEOUT so children aren't "legitimately working"
// while the parent times out.
export const SUBAGENT_BLOCKING_TIMEOUT = { minutes: 30 } as const;
