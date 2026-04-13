# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## About

Rekn — a durable agent orchestration service for running multiple AI agents with tool-call streaming, human-in-loop, subagents, and real-time observability via durable streams. Refer to `docs/ARCHITECTURE.md` for the full architecture spec.

## Tech Stack

- **Monorepo**: Bun workspaces + Turborepo
- **Server**: Fastify + oRPC + Drizzle ORM + PostgreSQL + Better Auth
- **Web**: React 19 + Vite + TanStack Router + TailwindCSS v4

## Commands

```bash
# Development
bun run dev              # Run all apps
bun run dev:server       # Run server only
bun run dev:web          # Run web only

# Code quality (run before committing)
bun run check-types      # TypeScript type checking
bun run lint             # Lint check
bun run fix              # Auto-fix lint/format issues

# Database (NEVER run these without explicit user request)
bun run db:push          # Push schema changes to database
bun run db:generate      # Generate migrations
bun run db:migrate       # Run database migrations
bun run db:studio        # Open Drizzle Studio UI
```

## Project Structure

```
apps/
  server/        # Fastify API (oRPC handlers, Better Auth)
  web/           # Admin portal (Vite + React + TanStack Router)
packages/
  contracts/     # Shared oRPC contracts and Zod schemas
  auth/          # Better Auth config + client
  db/            # Drizzle ORM schema + PostgreSQL connection
  env/           # Typed env vars (@t3-oss/env)
  config/        # Shared TypeScript config
```

## Core Principles

- **Simplicity First**: Make every change as simple as possible. Impact minimal code.
- **No Laziness**: Find root causes. No temporary fixes. Senior developer standards.
- **Minimal Impact**: Changes should only touch what's necessary. Avoid introducing bugs.

## Workflow Orchestration

### 1. Plan Mode Default
- Enter plan mode for ANY non-trivial task (3+ steps or architectural decisions)
- If something goes sideways, STOP and re-plan immediately - don't keep pushing
- Use plan mode for verification steps, not just building
- Write detailed specs upfront to reduce ambiguity

### 2. Subagent Strategy
- Use subagents liberally to keep main context window clean
- Offload research, exploration, and parallel analysis to subagents
- For complex problems, throw more compute at it via subagents
- One task per subagent for focused execution

### 3. Self-Improvement Loop
- After ANY correction from the user: update `tasks/lessons.md` with the pattern
- Write rules for yourself that prevent the same mistake
- Ruthlessly iterate on these lessons until mistake rate drops
- Review lessons at session start for relevant project

### 4. Verification Before Done
- Never mark a task complete without proving it works
- Diff behavior between main and your changes when relevant
- Ask yourself: "Would a staff engineer approve this?"
- Run tests, check logs, demonstrate correctness

### 5. Demand Elegance (Balanced)
- For non-trivial changes: pause and ask "is there a more elegant way?"
- If a fix feels hacky: "Knowing everything I know now, implement the elegant solution"
- Skip this for simple, obvious fixes - don't over-engineer
- Challenge your own work before presenting it

### 6. Autonomous Bug Fixing
- When given a bug report: just fix it. Don't ask for hand-holding
- Point at logs, errors, failing tests - then resolve them
- Zero context switching required from the user
- Go fix failing CI tests without being told how

## Task Management

1. **Plan First**: Write plan to `tasks/todo.md` with checkable items
2. **Verify Plan**: Check in before starting implementation
3. **Track Progress**: Mark items complete as you go
4. **Explain Changes**: High-level summary at each step
5. **Document Results**: Add review section to `tasks/todo.md`
6. **Capture Lessons**: Update `tasks/lessons.md` after corrections

## Code Style

- **Linting/Formatting**: Ultracite (Biome-based). Run `bun run fix` before committing.
- **Comments**: Only add JSDoc for public APIs or comments for genuinely complex logic. Avoid unnecessary comments.
- **Types**: Use explicit types for function parameters and return values when they enhance clarity.

## Best Practices

- Always run `bun run check-types` before committing to catch type errors
- Shared contracts/schemas go in `packages/contracts`
- Environment variables are typed via `packages/env` — import from `@rekn/env/server` or `@rekn/env/web`
- NEVER run database commands (`db:push`, `db:generate`, `db:migrate`, `db:studio`) unless the user explicitly tells you to
- NEVER run dev servers (`bun run dev`, `bun run dev:server`, `bun run dev:web`) — the user runs these themselves

## Review Guidelines

- Read `docs/ARCHITECTURE.md` before reviewing; treat it as the source of truth for system design.
- Verify agent orchestration logic aligns with the architecture (actor model, turn loop, streaming, workflow engine).
- Check that Restate integration patterns follow documented patterns (Virtual Objects, journal-based recovery, durable streams).
- Confirm responses match shared contracts in `packages/contracts`.
- Keep code clean and consistent: DRY, strict typing, predictable patterns, minimal comments.

<!-- intent-skills:start -->
# Skill mappings - when working in these areas, load the linked skill file into context.
skills:
  - task: "AI chat, streaming, useChat, or server-side chat() endpoints"
    load: "node_modules/@tanstack/ai/skills/ai-core/SKILL.md"
  - task: "Chat UI with useChat hook, message rendering, or SSE streaming from client"
    load: "node_modules/@tanstack/ai/skills/ai-core/chat-experience/SKILL.md"
  - task: "AI tool definitions, tool calling, tool approval flows, or client tools"
    load: "node_modules/@tanstack/ai/skills/ai-core/tool-calling/SKILL.md"
  - task: "AG-UI streaming protocol, SSE event types, or server-sent events for AI"
    load: "node_modules/@tanstack/ai/skills/ai-core/ag-ui-protocol/SKILL.md"
  - task: "AI provider adapters (OpenAI, Anthropic, Gemini, Ollama, Grok, Groq)"
    load: "node_modules/@tanstack/ai/skills/ai-core/adapter-configuration/SKILL.md"
  - task: "Chat middleware, lifecycle hooks, analytics, or tool caching"
    load: "node_modules/@tanstack/ai/skills/ai-core/middleware/SKILL.md"
  - task: "Structured LLM outputs with JSON schema, Zod outputSchema"
    load: "node_modules/@tanstack/ai/skills/ai-core/structured-outputs/SKILL.md"
  - task: "Connecting useChat to a custom backend or non-TanStack-AI server"
    load: "node_modules/@tanstack/ai/skills/ai-core/custom-backend-integration/SKILL.md"
  - task: "Durable streams setup, creating streams, reading with offsets"
    load: "apps/server/node_modules/@durable-streams/client/skills/getting-started/SKILL.md"
  - task: "Reading durable streams, live mode, SSE, subscriptions, reconnection"
    load: "apps/server/node_modules/@durable-streams/client/skills/reading-streams/SKILL.md"
  - task: "Writing or appending data to durable streams, IdempotentProducer"
    load: "apps/server/node_modules/@durable-streams/client/skills/writing-data/SKILL.md"
  - task: "Durable streams production deployment, Caddy, caching, CORS"
    load: "apps/server/node_modules/@durable-streams/client/skills/go-to-production/SKILL.md"
  - task: "TanStack Router Vite plugin, code splitting, route generation"
    load: "apps/web/node_modules/@tanstack/router-plugin/skills/router-plugin/SKILL.md"
  - task: "TanStack Router core concepts, route trees, createRouter, file conventions"
    # To load this skill, run: npx @tanstack/intent@latest list | grep router-core
  - task: "Route navigation, Link component, useNavigate, preloading, scroll restoration"
    # To load this skill, run: npx @tanstack/intent@latest list | grep navigation
  - task: "Route data loading, loaders, staleTime, pendingComponent, router context"
    # To load this skill, run: npx @tanstack/intent@latest list | grep data-loading
  - task: "Route auth guards, beforeLoad, redirect, protected routes, RBAC"
    # To load this skill, run: npx @tanstack/intent@latest list | grep auth-and-guards
  - task: "Route search params, validation, Zod adapters, search middlewares"
    # To load this skill, run: npx @tanstack/intent@latest list | grep search-params
  - task: "Environment variables, .env files, dotenv configuration"
    load: "node_modules/dotenv/skills/dotenv/SKILL.md"
<!-- intent-skills:end -->
