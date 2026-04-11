# rekn

A durable agent orchestration service for running multiple AI agents with tool-call streaming, human-in-loop, subagents, background tasks, and real-time multi-user observability via durable streams.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full architecture.

## Tech Stack

- **TypeScript** - Full type safety across the monorepo
- **TanStack Router** - File-based routing with full type safety
- **TailwindCSS v4** - Utility-first CSS
- **Fastify** - Fast, low-overhead web framework
- **oRPC** - End-to-end type-safe APIs with OpenAPI + Scalar docs
- **Bun** - Runtime and package manager
- **Drizzle ORM** - TypeScript-first ORM
- **PostgreSQL** - Metadata store (workflow DAGs, agent configs, user/org data)
- **Better Auth** - Authentication (email/password)
- **Turborepo** - Monorepo build orchestration
- **Restate** - Durable execution engine (actor model, crash recovery via journal replay, exactly-once tool execution, human-in-loop)
- **Durable Streams** - Real-time token/event streaming to clients via SSE (multi-subscriber, offset-based replay, producer idempotency)

## Getting Started

Install dependencies:

```bash
bun install
```

## Database Setup

1. Set up a PostgreSQL database.
2. Update `apps/server/.env` with your connection details:

```env
DATABASE_URL=postgresql://postgres:password@localhost:5432/postgres
BETTER_AUTH_SECRET=your-secret-min-32-chars
BETTER_AUTH_URL=http://localhost:3000
CORS_ORIGIN=http://localhost:3001,http://localhost:3000
```

3. Push the schema:

```bash
bun run db:push
```

Then start development:

```bash
bun run dev
```

- Web app: [http://localhost:3001](http://localhost:3001)
- API server: [http://localhost:3000](http://localhost:3000)
- API docs (Scalar): [http://localhost:3000/api/docs](http://localhost:3000/api/docs)
- Auth docs: [http://localhost:3000/api/auth/docs](http://localhost:3000/api/auth/docs)

## Project Structure

```
rekn/
├── apps/
│   ├── web/              # Frontend (React + Vite + TanStack Router)
│   └── server/           # Backend (Fastify + oRPC)
├── packages/
│   ├── contracts/        # Shared oRPC contracts & Zod schemas
│   ├── auth/             # Better Auth config (server + client)
│   ├── db/               # Drizzle ORM schema & connection
│   ├── env/              # Typed env vars (@t3-oss/env)
│   └── config/           # Shared TypeScript config
```

## UI Components

This project uses [shadcn/ui](https://ui.shadcn.com) components directly in `apps/web/src/components/ui/`.

Add new components:

```bash
npx shadcn@latest add accordion dialog -c apps/web
```

## Available Scripts

```bash
# Development
bun run dev              # Run all apps
bun run dev:server       # Run server only
bun run dev:web          # Run web only

# Code quality
bun run check-types      # TypeScript type checking
bun run lint             # Lint check (Biome via ultracite)
bun run fix              # Auto-fix lint/format issues

# Database
bun run db:push          # Push schema changes
bun run db:generate      # Generate migrations
bun run db:migrate       # Run migrations
bun run db:studio        # Open Drizzle Studio
bun run db:auth:generate # Regenerate Better Auth schema
```
