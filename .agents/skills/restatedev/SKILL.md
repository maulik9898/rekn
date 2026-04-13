---
name: Restatedev
description: Use when building durable AI agents, workflows, microservice orchestration, or event processing systems. Reach for Restate when you need automatic failure recovery, state management, reliable communication between services, or when building long-running processes that must survive crashes and restarts.
metadata:
    mintlify-proj: restatedev
    version: "1.0"
---

# Restate Skill

## Product summary

Restate is a runtime that turns AI agents, workflows, and backend services into durable processes. It sits between your services and incoming requests, providing **durable execution** — automatically recording every step of your code and replaying from the last completed step if failures occur. Services are regular applications (TypeScript, Java, Python, Go, Rust) that embed the Restate SDK and expose handlers over HTTP. The Restate Server (a single Rust binary) manages orchestration, state, and resilience. Deploy services anywhere (Kubernetes, Lambda, Vercel, Docker) and register them with Restate via `restate deployments register <endpoint>`. Access the UI at port 9070 and invoke handlers via HTTP at port 8080.

**Key files and commands:**
- Service definition: `restate.service()`, `restate.object()`, `restate.workflow()` (SDK)
- Durable steps: `ctx.run()` wraps non-deterministic operations
- State access: `ctx.get()`, `ctx.set()` for Virtual Objects and Workflows
- CLI: `restate deployments register`, `restate invocations ls`, `restate services config edit`
- Config: Handler-level options for retries, timeouts, retention, privacy

## When to use

**Reach for Restate when:**
- Building AI agents that make multiple LLM calls and tool executions that can fail
- Implementing workflows that must survive crashes and resume exactly where they left off
- Coordinating calls across multiple microservices with automatic retries and failure handling
- Processing events with exactly-once guarantees and automatic recovery
- Building stateful services (user accounts, shopping carts, chat sessions) that need persistent K/V state
- Running long-running processes on serverless platforms (Lambda, Vercel) without paying for idle time
- You need idempotency guarantees without adding extra code

**Do not use Restate for:**
- Simple stateless API endpoints (use a standard web framework)
- Real-time systems requiring sub-millisecond latency
- Applications that don't need failure recovery or state persistence

## Quick reference

### Service types

| Type | Use case | State | Concurrency | Key feature |
|------|----------|-------|-------------|-------------|
| **Basic Service** | API calls, sagas, background jobs, ETL | None | Unlimited parallel | Durable execution only |
| **Virtual Object** | User accounts, carts, agents, state machines | Persistent K/V per key | Single writer per key + concurrent readers | Built-in state + durable execution |
| **Workflow** | Approvals, onboarding, multi-step flows | Persistent K/V per ID | Single `run` handler + concurrent signals | Exactly-once per ID + interaction |

### Handler invocation patterns

```bash
# Basic Service
curl localhost:8080/MyService/myHandler --json '{"key": "value"}'

# Virtual Object (with key)
curl localhost:8080/MyObject/myKey/myHandler --json '{"key": "value"}'

# Workflow (with ID)
curl localhost:8080/MyWorkflow/myWorkflowId/run --json '{"key": "value"}'

# Send without waiting for response
curl localhost:8080/MyService/myHandler/send --json '{"key": "value"}'

# With idempotency key (deduplicates for 24 hours)
curl localhost:8080/MyService/myHandler \
  -H 'idempotency-key: unique-key' \
  --json '{"key": "value"}'
```

### Durable execution primitives

| Primitive | Purpose | Example |
|-----------|---------|---------|
| `ctx.run()` | Persist non-deterministic operations (API calls, DB writes) | `await ctx.run(() => callExternalAPI())` |
| `ctx.get()` / `ctx.set()` | Read/write state (Virtual Objects, Workflows only) | `await ctx.get("cart")` |
| `ctx.sleep()` | Durable timer | `await ctx.sleep({seconds: 60})` |
| `ctx.promise()` | Wait for external signal | `await ctx.promise("approval").value()` |
| `ctx.serviceClient()` | Call another service durably | `await client.handler(input)` |
| `ctx.rand.uuidv4()` | Deterministic UUID (replayed on retry) | `const id = ctx.rand.uuidv4()` |

### Configuration options (service or handler level)

```typescript
// Retry policy
retryPolicy: {
  initialInterval: { seconds: 1 },
  maxInterval: { seconds: 30 },
  maxAttempts: 10,
  onMaxAttempts: "pause" // or "kill"
}

// Timeouts
inactivityTimeout: { minutes: 15 },  // Max wait for journal entries
abortTimeout: { minutes: 15 },       // Max wait to gracefully terminate

// Retention
idempotencyRetention: { days: 3 },   // How long to deduplicate
journalRetention: { days: 7 },       // How long to keep execution logs
workflowRetention: { days: 3 },      // How long to access workflow state

// Privacy
ingressPrivate: true,                // Block HTTP/Kafka, allow service-to-service only

// State
enableLazyState: true                // Load state on-demand (for large state)
```

## Decision guidance

### When to use each service type

| Scenario | Choose |
|----------|--------|
| Stateless API, background job, saga | **Basic Service** |
| Entity with persistent state (user, cart, agent) | **Virtual Object** |
| Multi-step process that runs once per ID | **Workflow** |
| Need to model a state machine | **Virtual Object** |
| Need to wait for external approval | **Workflow** |

### Retry strategy: pause vs. kill

| Condition | Choose |
|-----------|--------|
| Transient error (network, timeout, rate limit) | **Pause** — manual resume later |
| Permanent error (invalid input, business rule) | **Kill** — fail fast, but add compensation logic |
| Unknown error type | **Pause** — safer default |

### State storage: Restate vs. database

| Scenario | Use Restate state | Use database |
|----------|-------------------|--------------|
| Session state, agent memory, workflow progress | ✓ | |
| Large datasets, complex queries | | ✓ |
| State shared across multiple services | | ✓ |
| State tied to a single entity/workflow | ✓ | |

### Eager vs. lazy state loading

| Condition | Choose |
|-----------|--------|
| State is small, handler uses most fields | **Eager** (default) |
| State is large, handler uses few fields | **Lazy** |
| Running on Lambda with bidirectional streaming | **Eager** (lazy requires replay) |

## Workflow

### Typical task: Build a durable service

1. **Define the service type** — Choose Basic Service, Virtual Object, or Workflow based on your use case.

2. **Write handlers** — Implement business logic using the Restate SDK:
   - Wrap external calls in `ctx.run()` to make them durable
   - Use `ctx.get()`/`ctx.set()` for state (Objects/Workflows only)
   - Use `ctx.serviceClient()` to call other services
   - Use `ctx.promise()` to wait for external signals (Workflows only)

3. **Configure behavior** — Set retry policy, timeouts, retention, and privacy at service or handler level.

4. **Deploy the service** — Package as a container/function and deploy to your platform (Kubernetes, Lambda, Vercel, Docker).

5. **Register with Restate** — Tell Restate where the service is running:
   ```bash
   restate deployments register http://my-service:9080
   ```

6. **Invoke handlers** — Call via HTTP, Kafka, or typed SDK clients:
   ```bash
   curl localhost:8080/MyService/myHandler --json '{"input": "value"}'
   ```

7. **Monitor execution** — Open the UI at `http://localhost:9070` to see execution traces, state, and invocation history.

8. **Manage invocations** — Pause, resume, cancel, or kill invocations via CLI or UI:
   ```bash
   restate invocations pause <invocation-id>
   restate invocations resume <invocation-id>
   ```

### Typical task: Build a durable AI agent

1. **Create a service handler** — Define a handler that will run your agent logic.

2. **Wrap LLM calls** — Use `ctx.run()` to persist every LLM response so it's not re-fetched on recovery.

3. **Wrap tool executions** — Use `ctx.run()` for tool calls to ensure side effects execute exactly once.

4. **Implement the agentic loop** — Call LLM, process tool calls, repeat until done. Restate journals each step.

5. **Integrate with an AI SDK** (optional) — Use Vercel AI, OpenAI Agents, Google ADK, or Pydantic AI with Restate extensions for automatic LLM call persistence.

6. **Deploy and register** — Same as above.

7. **Invoke the agent** — Send a request with the user prompt; Restate handles recovery if the agent crashes mid-execution.

## Common gotchas

- **Forgetting to wrap external calls in `ctx.run()`** — Non-deterministic operations (API calls, DB writes, UUID generation) must be wrapped or they'll re-execute on retry, causing duplicates or inconsistency. Always use `ctx.run()`.

- **Using `Math.random()` or `Date.now()` directly** — These are non-deterministic and will return different values on replay. Use `ctx.rand.random()`, `ctx.rand.uuidv4()`, and `ctx.date.now()` instead.

- **Storing state in service memory** — Services are stateless. Use Virtual Objects or Workflows for persistent state, or a database for shared state.

- **Calling external services without Restate SDK** — Direct HTTP calls outside `ctx.run()` won't be retried or journaled. Always use `ctx.serviceClient()` for Restate services or `ctx.run()` for external APIs.

- **Not registering the deployment** — Restate won't route requests to your service until you register it with `restate deployments register`. The UI won't show your service until registration.

- **Exceeding inactivity timeout** — Long-running `ctx.run()` blocks (e.g., 3-minute LLM calls) will timeout by default (1 minute). Increase `inactivityTimeout` and `abortTimeout` in configuration.

- **Throwing non-terminal errors for permanent failures** — By default, all errors are retried. For permanent errors (invalid input, business rule violation), throw `TerminalError` to stop retries immediately.

- **Workflow resubmission** — Workflows run exactly once per ID. Resubmitting the same workflow ID will fail with "Previously accepted". Use idempotency keys for services instead.

- **Forgetting compensation logic** — When a terminal error occurs, your system may be in an inconsistent state. Implement sagas (compensation logic) to undo previous actions in the catch block.

- **Lazy state on Lambda** — Lazy state loading requires bidirectional streaming, which Lambda doesn't support. Use eager state loading on Lambda, or accept the cost of replay.

## Verification checklist

Before submitting work with Restate:

- [ ] All external calls (API, DB, UUID generation) are wrapped in `ctx.run()`
- [ ] Deterministic values use `ctx.rand.*` and `ctx.date.now()`, not `Math.random()` or `Date.now()`
- [ ] Service is deployed and registered: `restate deployments register <endpoint>`
- [ ] Handler can be invoked via HTTP and returns expected output
- [ ] Retry policy is appropriate (pause for transient, kill for permanent errors)
- [ ] Timeouts are set correctly for long-running operations (LLM calls, etc.)
- [ ] State is stored in Virtual Objects/Workflows or a database, not in service memory
- [ ] Terminal errors are thrown for permanent failures, not retried indefinitely
- [ ] Compensation logic is in place for sagas (if needed)
- [ ] Execution trace in UI shows correct step-by-step execution
- [ ] Invocation recovers correctly after simulated failure (kill service, restart, verify resume)

## Resources

**Comprehensive navigation:** [https://docs.restate.dev/llms.txt](https://docs.restate.dev/llms.txt)

**Critical pages:**
- [Key Concepts](https://docs.restate.dev/foundations/key-concepts) — Understand durable execution, resilient communication, and consistent state
- [Services](https://docs.restate.dev/foundations/services) — Learn the three service types and when to use each
- [Service Configuration](https://docs.restate.dev/services/configuration) — Configure retries, timeouts, retention, and privacy

---

> For additional documentation and navigation, see: https://docs.restate.dev/llms.txt