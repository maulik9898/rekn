# Local + Cloud Product Split — Working Reference

## Status

- Working agreement captured from architecture discussion on 2026-04-21.
- Intended as future reference, not as a final implementation spec.
- If this doc conflicts with code, prefer the code for current behavior and treat this doc as target direction unless stated otherwise.

## Core Agreement

- The chat feature should feel the same in local and cloud modes.
- The shared execution boundary should be the sandbox/workspace runtime, not provider-specific SDK calls from the agent loop.
- `local`, `e2b`, and future `daytona` should be execution providers behind one common tool/runtime surface.
- Web should be cloud-only.
- Desktop should be hybrid: it can use cloud auth/cloud APIs and also expose local-only execution and local-only threads.
- Local Restate is acceptable, but as a sidecar/runtime process, not as an in-process embedded library.
- The frontend renderer can be largely shared across web and desktop, but host bootstraps and injected capabilities should differ.
- For v1, `threadId` and `sessionId` should be treated as the same identity and key the same Restate `AgentSession` Virtual Object.
- `sandboxId` should be a separate nullable identity attached to a thread when a workspace-backed environment exists.
- New chats should stay draft-only in frontend state until the first send. No backend thread/VO/sandbox should be created just because the user opened a compose surface.
- Both local and cloud should support two thread modes:
  plain chat with no workspace/sandbox, and workspace-backed chat with sandbox tools enabled.
- Preferred local access model:
  same-machine desktop traffic can use the oRPC Electron adapter;
  optional private-network / remote reuse can be provided by a CLI `serve` mode that starts an HTTP local host.
- Chat/thread history should not be stored in the project folder by default.
- Restate should be treated primarily as runtime state and durable execution, not as the only UI/query store for thread and project indexing.
- Avoid a single whole-app `LOCAL_MODE=true/false` switch. Prefer explicit per-thread host (`local` or `cloud`) plus workspace attachment state (`none`, local folder, or cloud repo/branch). Web simply does not expose `local`.

## Shared Across Local and Cloud

- Chat UI and interaction model.
- Message shape and stream/event model.
- Agent loop / turn loop semantics.
- Prompting model and tool-call behavior.
- Tool names and high-level result shapes.
- Subagent behavior.
- Most renderer components and frontend state flow.
- API concepts such as `createThread`, `sendMessage`, `getHistory`, and `getStatus`.
- The user-facing expectation that the agent can inspect files, execute commands, and modify code through a consistent tool surface.

## Different Across Local and Cloud

- Thread storage location.
- Project/workspace metadata storage.
- Auth, org, billing, and RBAC ownership.
- Sharing and visibility of threads/runs.
- Trigger model:
  local is primarily user-driven from the desktop app;
  cloud can also be triggered by webhooks, cron, Slack, Linear, workflow edges, and other external events.
- Availability guarantees:
  local runs while the local runtime is running;
  cloud can be always-on.
- Secrets source:
  local can use machine-local storage/keychain/env;
  cloud can use org/user/cloud secret stores.
- Operational ownership:
  local logs/state live on the device;
  cloud logs/state live in centralized infrastructure.

## Thread and Workspace Modes

Use the same external user message shape everywhere. The difference should live on the thread/workspace attachment, not on the message payload.

The four valid thread modes are:

- Local plain chat:
  thread lives locally, workspace kind is `none`, `sandboxId = null`, and sandbox tools are not exposed.
- Local workspace chat:
  thread lives locally, workspace is a local folder, optional git branch metadata may be attached if git is detected, and sandbox tools are exposed through the local provider.
- Cloud plain chat:
  thread lives in cloud, workspace kind is `none`, `sandboxId = null`, and sandbox tools are not exposed.
- Cloud workspace chat:
  thread lives in cloud, workspace is a repo + branch binding, and sandbox tools are exposed through the cloud provider.

This means “no sandbox” is valid in both local and cloud. `none` belongs to the workspace/sandbox attachment, not to the host.

## What the Sandbox Boundary Should Own

If the sandbox/workspace abstraction is rich enough, local and cloud agent behavior can stay almost identical.

The shared sandbox/runtime boundary should cover:

- File read/write/list/delete.
- One-shot command execution.
- Background jobs/services.
- Process status and lifecycle.
- Log tailing/output reads.
- Git operations, either directly or via `exec`.
- Port and preview URL discovery.

The sandbox/runtime boundary should not be the primary owner of:

- Thread/sidebar/project indexing.
- User/org/billing/auth records.
- Cloud workflow scheduling and external integrations.
- High-level product visibility and sharing rules.

## Current Repo Reality

Today, the live `Sandbox` Restate object in `apps/server/src/restate/services/sandbox.ts` is still narrower than the target abstraction above. It currently exposes:

- `readFile`
- `writeFile`
- `readdir`
- `mkdir`
- `deleteFile`
- `exec`

The broader provider-agnostic workspace/runtime direction is described in:

- `docs/SANDBOX_ENV_DESIGN.md`
- `docs/SANDBOX_IMPLEMENTATION_LOG.md`

Those docs describe a richer workspace layer that would better support the “same chat, different backend provider” model. Until that broader layer lands in code, this doc should be read as target architecture rather than a statement of current implementation completeness.

## Storage Model

Use three storage layers and keep them conceptually separate.

### 1. Project Folder

This is the user’s actual code/workspace directory.

It should contain:

- source code
- config checked into the project if the user explicitly wants that
- files created or edited by the agent inside the workspace

It should not contain chat history by default.

### 2. Product Metadata Store

This is where thread/project/sidebar metadata lives.

Recommended use:

- local desktop: SQLite
- cloud: Postgres

This store should hold:

- projects
- threads
- thread titles
- thread ordering / timestamps
- pinned / archived / deleted state
- thread-to-session/runtime mapping
- last message preview if desired

This store exists to answer product queries such as:

- “list all threads for this project”
- “sort by last updated”
- “show sidebar sections”
- “search chats”

### 3. Runtime State

This is where Restate and durable streams fit.

Recommended use:

- per-thread/session durable state
- current turn state
- sandbox identity/config
- subagent state
- live event streams

Restate can hold message history too, but that does not remove the need for a normal DB index if the product needs efficient sidebar/project/thread queries.

## Current Working Identity Model

For v1, keep the model simple.

- `threadId = sessionId`
- the Restate `AgentSession` Virtual Object is keyed by that id
- that object stores messages and runtime state for the thread
- `sandboxId` is a separate nullable field on that thread state

This means:

- the same thread VO is reused across many sends over time
- plain chat threads keep `sandboxId = null`
- workspace-backed threads keep a non-null `sandboxId` once attached/provisioned

If the product later needs separate run records or multiple runtime instances per thread, that can be added later. It is not required for the current design.

## Draft and First-Send Lifecycle

New chats should be created as draft UI state first.

Recommended flow:

- User opens a new chat:
  no backend thread yet, no Restate VO yet, no sandbox yet.
- User selects repo/branch or local folder:
  this updates draft intent only.
- User sends the first message:
  backend creates the thread id / Restate VO and resolves sandbox requirements before the first agent turn runs.

For plain chat:

- create the thread/VO on first send
- keep `sandboxId = null`
- omit sandbox tools

For workspace-backed chat:

- create the thread/VO on first send
- resolve, attach, or provision the sandbox before the first turn executes
- only then start the agent turn with sandbox tools available

Cloud repo/branch threads should provision or attach the sandbox at first send, not merely when the repo/branch picker changes. This avoids paying for abandoned drafts while still ensuring the first coding turn runs with a ready environment.

## Sandbox Reuse Rules

### Local

For local workspaces, the real identity is the folder/worktree path.

- Same normalized folder path should usually resolve to the same local sandbox/environment.
- Local git branch is optional metadata, not strong identity.
- If the user wants true branch isolation locally, use separate folders or git worktrees, which should then map to different workspace keys and different sandboxes.

In practice, local callers should not need to pass the same sandbox id manually. The host can usually resolve the existing sandbox by normalized workspace path.

### Cloud

For cloud workspaces, the workspace intent is repo + branch.

- A thread may attach an existing sandbox if one already exists for that repo + branch.
- A thread may also provision a fresh sandbox for the same repo + branch.
- If an existing sandbox is attached, the backend must validate that the sandbox actually matches the requested repo + branch binding.

Unlike local, same repo + branch does not have to mean same sandbox. Reuse is allowed, not forced.

## Restate vs Normal DB

Restate can store:

- session state
- runtime messages
- turn state
- subagent state
- sandbox state

But a normal DB is still recommended for:

- project/thread indexing
- sorting/filtering
- sidebar/search views
- ownership/sharing metadata

Reasonable compromise for v1:

- keep actual message bodies in Restate
- keep project/thread/session metadata in SQLite/Postgres

This keeps the DB small while still giving the product a proper query/index layer.

## Host Model

### Cloud Host

Recommended responsibilities:

- Fastify + oRPC
- Better Auth and cloud auth/session handling
- Postgres-backed product metadata
- cloud Restate
- durable streams
- cloud sandbox providers such as E2B and later Daytona
- cloud-only integrations/workflows/triggers

Security rules:

- SaaS should never mount desktop-only APIs.
- SaaS may expose shared workspace/sandbox APIs, but only for cloud providers such as `e2b` or `daytona`.
- SaaS must reject `provider=local`.

### Desktop Host

Recommended responsibilities:

- Electron main/preload/renderer
- local host for local APIs
- local SQLite-backed product metadata
- local Restate
- local durable streams
- local sandbox provider
- cloud auth reuse
- cloud API client for cloud threads/workflows/account data

Local and cloud can coexist in desktop. Web should expose cloud-only behavior.

## Transport Model

The UI needs an application boundary for operations such as:

- `createThread`
- `sendMessage`
- `getThreadHistory`
- local project/workspace actions

There are three useful transport modes:

### 1. Cloud HTTP

- Fastify + oRPC over HTTP
- used by web and by desktop for cloud-backed features

### 2. Desktop Same-Machine IPC

- oRPC Electron adapter over MessagePort / preload / main-process wiring
- best for same-machine Electron usage
- no standalone HTTP server required
- ideal for privileged desktop APIs and local same-machine access

### 3. Optional Local HTTP Serve Mode

- Fastify + oRPC over HTTP
- started explicitly by a CLI or host command such as `rekn host serve`
- suitable for private-network reuse, another Electron app, CLI clients, or other non-Electron local consumers

The key rule is:

- API meaning should be shared
- transport can vary by host and deployment mode

So the same shared APIs can be mounted:

- on Fastify in cloud
- on the oRPC Electron adapter in desktop same-machine mode
- on Fastify again in optional CLI/LAN serve mode

Fastify is therefore not strictly required for purely same-machine local desktop usage. It becomes useful when the local host needs to be reachable over a private network or by non-Electron clients.

## Durable Event Streams — Transport Research

Notes from evaluating options for carrying tool-call/message streams to the renderer in desktop, where there may not be a local HTTP server.

### Current implementation

- Self-hosted `@durable-streams/client` + `@durable-streams` server.
- Wire: HTTP for writes + create; SSE (with long-poll fallback) for reads.
- Renderer subscribes via `fetch(url, {live: "sse"})` against `${SERVER}/api/agent-sessions/:id/stream`, which proxies to the durable-streams server.
- Requires a reachable HTTP endpoint from the renderer.

### oRPC Durable Iterator — evaluated, not a fit

Reference: https://orpc.dev/docs/integrations/durable-iterator

Key facts:

- Transport is **WebSocket only** for the data plane (control plane can be HTTP/RPC).
- Backend is **Cloudflare Durable Objects only**. "While not limited to Cloudflare Durable Objects, it's currently the only supported implementation."
- Durability model: auto-reconnect + event replay inside a `resumeRetentionSeconds` window. Event IDs are controlled by the library (custom IDs ignored).
- Package is `@orpc/experimental-durable-iterator` — explicitly experimental.

Why it does not solve the desktop/Electron streaming gap:

- WS still needs an HTTP upgrade endpoint, so the renderer still needs a reachable port. It does not replace a local HTTP listener with pure MessagePort/IPC.
- Migrating the cloud side to Cloudflare Durable Objects is a substantial platform change.
- The oRPC Electron adapter (`@orpc/client/message-port`) is unary RPC over MessagePort and is a separate, non-durable code path. It does not replay events.

When oRPC Durable Iterator would be worth revisiting:

- If/when cloud stream serving moves to Cloudflare Workers + Durable Objects.
- If the library later grows a non-CF backend or a non-WS transport.

### Remaining options for desktop streams

Still the same three candidates from the gap analysis:

1. Local HTTP/SSE server on a localhost port (simplest; defeats the "no HTTP needed for same-machine" goal but is fine in practice).
2. Custom streaming transport over MessagePort/IPC, wrapping the durable-streams server via the Electron main process (our own impl; non-trivial).
3. Electron `protocol.handle()` to intercept `fetch` to a synthetic origin and route to the in-process durable-streams handler (Electron-specific glue).

Decision deferred; see Open Items.

## API Surface Split

The route split should be by capability, not by transport.

### Shared APIs

These should exist in both local and cloud hosts, backed by different providers as needed:

- `threads.*`
- `workspace.readFile`
- `workspace.writeFile`
- `workspace.readdir`
- `workspace.mkdir`
- `workspace.deleteFile`
- `workspace.exec`
- future `sandbox.*` / jobs / ports / logs APIs if they are made provider-neutral

These APIs may be mounted over different transports:

- cloud Fastify/oRPC
- Electron adapter in desktop
- optional local Fastify/oRPC serve mode

### Desktop-Only APIs

These are tied to the Electron shell or local machine UX and should not be mounted in SaaS:

- `desktop.pickFolder`
- `desktop.openExternal`
- `desktop.window.*`
- `desktop.notifications.*`
- other OS integrations that do not make sense in cloud

### Cloud-Only APIs

These belong only to the SaaS/cloud host:

- `org.*`
- `billing.*`
- `workflows.*`
- `integrations.*`
- webhook / cron / external event management

`workspace.*` and sandbox-backed execution are therefore not “local-only” APIs. They are shared APIs with different providers underneath.

## Typed Direction

The contract should be a strict discriminated union, not a loose bag of optional fields.

Recommended direction:

- `host` should be `local` or `cloud`
- `workspace.kind` should be:
  `none`, `folder`, or `repo`
- `sandbox` should only allow attach/provision/reuse choices when a workspace exists
- plain chat should be represented by `workspace.kind = "none"` and no sandbox attachment

Illustrative shape:

```ts
type CreateThreadInput =
  | {
      host: "local";
      workspace: { kind: "none" };
      modelId?: string;
      initialMessage?: UIMessage;
    }
  | {
      host: "local";
      workspace: {
        kind: "folder";
        path: string;
        git?: { branch?: string | null };
      };
      sandbox?: { kind: "auto" } | { kind: "attach"; sandboxId: string } | { kind: "force-new" };
      modelId?: string;
      initialMessage?: UIMessage;
    }
  | {
      host: "cloud";
      workspace: { kind: "none" };
      modelId?: string;
      initialMessage?: UIMessage;
    }
  | {
      host: "cloud";
      workspace: {
        kind: "repo";
        repo: string;
        branch: string;
      };
      sandbox?: { kind: "provision" } | { kind: "attach"; sandboxId: string };
      modelId?: string;
      initialMessage?: UIMessage;
    };
```

This keeps impossible states unrepresentable:

- no `host: "cloud"` with a local folder
- no `host: "local"` with a cloud repo
- no sandbox attach when `workspace.kind = "none"`
- no fake `host: "none"` state just to represent plain chat

## Fastify + oRPC Guidance

Do not try to make local and cloud be the same backend process.

Recommended approach:

- keep `apps/server` as the cloud Fastify/oRPC host
- let desktop use the oRPC Electron adapter for same-machine local access
- optionally add a CLI/host `serve` mode that starts a local Fastify/oRPC host when network reachability is needed
- share contract shapes where sensible
- inject local or cloud implementations behind those contracts

The host layer should remain a delivery layer. It should not be the place where product logic permanently lives.

Good separation:

- `packages/contracts`
  shared Zod/oRPC contracts
- host-specific wiring in each app
- optional shared service/router factory later if duplication grows

The same shared service/router logic should be mountable on:

- Fastify in cloud
- the Electron adapter in desktop
- Fastify again in CLI serve mode if needed

Avoid package explosion too early. A minimal split is acceptable:

- `packages/contracts`
- `apps/server`
- `apps/web`
- `apps/desktop`

Add a shared application/service package only when the host code starts diverging in avoidable ways.

## Renderer/UI Reuse

The best reuse target is the renderer/UI layer, not the entire host.

Recommended rule:

- share the React UI and high-level client interfaces
- do not force web and desktop to share the same host process
- inject runtime config / capabilities so the same renderer can know whether local APIs exist
- let web boot with cloud-only clients
- let desktop boot with cloud clients plus local IPC clients, and optionally a local HTTP client when serve mode is active

Desktop can reuse cloud auth and much of the same UI shell while also exposing local-only capabilities.

Desktop should be allowed to show both:

- cloud projects/threads
- local projects/threads

Web should only show cloud projects/threads.

## Thread Host

Threads should carry an explicit host:

- `local`
- `cloud`

That host decides where the thread lives. Workspace attachment decides whether sandbox tools exist.

This keeps the UI and routing model clear:

- desktop can open both local and cloud threads
- web only creates and opens cloud threads

This is preferable to a global local/cloud app mode.

## Packaging Direction

### Web

- cloud-only renderer
- cloud auth
- cloud APIs
- no local runtime

### Desktop

Bundle:

- Electron main
- Electron preload
- shared renderer
- local metadata DB and migrations
- local Restate sidecar/runtime
- local durable streams
- local host/runtime startup logic
- cloud API client/auth logic

Desktop is therefore a hybrid client, not a separate product with a completely different UX.

## Superset Reference Pattern

Superset was reviewed as an external reference and confirmed a useful hybrid pattern:

- desktop has a local API boundary and a separate cloud API boundary
- desktop uses a local SQLite + Drizzle store for local metadata
- desktop still talks to cloud APIs for auth and cloud-backed features
- web uses cloud-only packages and does not depend on the local desktop DB package

The useful takeaway is the separation pattern, not the exact implementation.

## oRPC Multiservice Playground Reference Pattern

The oRPC multiservice monorepo playground is also a useful reference:

- Repository:
  `https://github.com/middleapi/orpc-multiservice-monorepo-playground`

What it demonstrates well:

- contract-first package boundaries
- separate `*-contract` and `*-service` packages per domain
- an API app that aggregates multiple service routers/handlers under different prefixes
- service-local middleware and context composition through oRPC `implement(contract)`

Useful patterns from that repo:

- each domain owns its own contract package
  (`auth-contract`, `chat-contract`, `planet-contract`)
- each domain implementation package imports and implements its own contract
  (`auth-service`, `chat-service`, `planet-service`)
- the API app mounts multiple handlers with different prefixes
  (`/rpc/auth`, `/rpc/planet`, `/rpc/chat`)
- the web app creates per-service clients from shared contracts

What is useful for Rekn:

- it is a good example of how one shared API package can expose multiple router groups cleanly
- it reinforces the idea that contracts should be shared, while implementations can stay in separate packages or router modules
- it supports the recommendation to split Rekn routes by meaning:
  shared, local-only, and cloud-only
- it shows that service composition can happen in one host app without collapsing all domains into one huge router file

What is not covered by that repo:

- local vs cloud host separation
- Electron / desktop transport
- same renderer booted in web and desktop with different capabilities
- host policy such as rejecting `provider=local` in SaaS

So the right takeaway is:

- borrow the contract-first and router-composition ideas
- do not treat it as a full template for Rekn’s local/cloud architecture

For Rekn, the most applicable adaptation would be:

- keep shared contracts in `packages/contracts`
- keep shared service/router builders in a shared package when needed
- export multiple composed routers rather than one giant universal router
- mount those routers differently in cloud, desktop IPC, and optional CLI `serve` hosts

## What Is Agreed

- Same chat/tool UX across local and cloud is the right direction.
- The sandbox/workspace runtime should be the shared execution façade.
- For v1, `threadId` and `sessionId` can be treated as the same identity and key the same Restate VO.
- `sandboxId` should be separate and nullable.
- Draft chats should stay client-side until first send.
- Plain chat and workspace-backed chat should both work in both hosts.
- Local same-folder threads should usually reuse the same sandbox/environment.
- The renderer can be largely shared across web and desktop.
- Same-machine local desktop access can use the oRPC Electron adapter.
- Optional private-network / remote reuse can be added through a CLI `serve` mode that starts a local HTTP host.
- Shared APIs should include `threads.*` and `workspace.*`; they are not inherently local-only.
- Desktop-only shell APIs should stay separate from shared workspace/thread APIs.
- Contract-first router composition, like the oRPC multiservice playground, is a good reference for package boundaries and multi-router exports.
- Local and cloud should differ mainly in storage ownership, environment ownership, sharing, and trigger model.
- Desktop should be hybrid.
- Web should be cloud-only.
- Project folders should stay clean by default.
- Restate should not be the only query/index store for product-facing thread/project views.
- Avoid over-fragmenting the repo into many packages before the boundary pressure is real.

## Open Items

The following items were not fully decided and should remain explicit follow-up questions.

- [ ] Exact local DB schema for projects, threads, messages, and session mapping.
- [ ] Exact cloud DB schema for project/thread/session metadata.
- [ ] Whether message bodies should live only in Restate or also be mirrored into SQLite/Postgres.
- [ ] Whether the unified `threadId = sessionId` model should stay permanent or later split into separate run/session concepts.
- [ ] Whether and how local threads can be exported, imported, or synced to cloud.
- [ ] Exact secret-storage implementation for desktop and how env/credentials are injected into local sandbox execution.
- [ ] Exact product guarantee wording for local background jobs versus cloud always-on automation.
- [ ] Exact desktop packaging story for local Restate and other local sidecars.
- [ ] Exact renderer bootstrap strategy:
  one shared route tree with capability injection, or a shared renderer layer imported by separate web/desktop entrypoints.
- [ ] Exact local/cloud navigation model in the desktop sidebar.
- [ ] Exact split between shared APIs, local-only APIs, and cloud-only APIs.
- [ ] Exact final Zod/oRPC shape for `CreateThreadInput` and sandbox attachment resolution.
- [ ] Exact Electron-adapter wiring for shared local APIs and which APIs remain IPC-only.
- [ ] Exact CLI `serve` mode shape for private-network/local-host access:
  command name, bind address, token auth, and lifecycle.
- [ ] When the richer workspace/runtime abstraction from `docs/SANDBOX_ENV_DESIGN.md` will replace or extend the current narrower `Sandbox` VO implementation.
- [ ] Final workflow/event-trigger model for cloud automation features such as Linear, Slack, cron, and external events.

## Short Version

- Same chat experience: yes.
- Same sandbox/runtime-facing tool surface: yes.
- Same external user message shape: yes.
- `threadId = sessionId` for v1: yes.
- `sandboxId` separate and nullable: yes.
- No backend object until first send: yes.
- Shared renderer across web and desktop: yes, with host-specific bootstrap/capabilities.
- Electron adapter for same-machine local access: yes.
- Optional CLI HTTP serve mode for LAN/private-network reuse: yes.
- Same storage, auth, trigger, and visibility model: no.
- Web should be cloud-only.
- Desktop should be hybrid.
- Sandbox abstracts execution.
- A normal DB still indexes projects/threads for the product.
