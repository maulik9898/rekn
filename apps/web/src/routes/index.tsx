import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import type { FormEvent } from "react";
import { useMemo, useState } from "react";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAgentSession } from "@/hooks/use-agent-session";
import { orpc } from "@/utils/orpc";

const searchSchema = z.object({
  session: z.string().default("demo"),
});

export const Route = createFileRoute("/")({
  component: HomeComponent,
  validateSearch: searchSchema,
});

function HomeComponent() {
  const healthCheck = useQuery(orpc.healthCheck.queryOptions());
  const { session: sessionParam } = Route.useSearch();
  const navigate = useNavigate();
  const [sessionId, setSessionId] = useState(sessionParam);
  const normalizedSessionId = useMemo(
    () => sessionId.trim() || "demo",
    [sessionId]
  );
  const session = useAgentSession(normalizedSessionId);
  const [draft, setDraft] = useState("What's the weather in San Francisco?");

  async function submitMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await session.sendMessage(draft);
    setDraft("");
  }

  return (
    <main className="mx-auto grid min-h-[calc(100vh-5rem)] w-full max-w-5xl grid-rows-[auto_1fr_auto] gap-4 px-4 py-4">
      <section className="flex flex-col gap-3 border-b pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <h1 className="font-semibold text-2xl tracking-tight">
            Durable agent session
          </h1>
          <p className="max-w-2xl text-muted-foreground text-sm">
            Open this page in another tab with the same session id. Messages and
            agent output are read from the same durable stream.
          </p>
        </div>

        <div className="flex min-w-0 flex-col gap-2 sm:w-64">
          <label className="font-medium text-xs" htmlFor="session-id">
            Session id
          </label>
          <Input
            id="session-id"
            onChange={(event) => {
              const value = event.target.value;
              setSessionId(value);
              navigate({
                to: "/",
                search: { session: value.trim() || "demo" },
                replace: true,
              });
            }}
            placeholder="demo"
            value={sessionId}
          />
        </div>
      </section>

      <section className="grid min-h-0 gap-3">
        <div className="flex flex-wrap items-center gap-3 text-muted-foreground text-xs">
          <StatusDot
            active={Boolean(healthCheck.data)}
            label={
              healthCheck.isLoading
                ? "API checking"
                : healthCheck.data
                  ? "API connected"
                  : "API disconnected"
            }
          />
          <StatusDot
            active={session.status === "connected"}
            label={`Stream ${session.status}`}
          />
          <StatusDot
            active={session.sessionGenerating}
            label={session.sessionGenerating ? "Agent running" : "Agent idle"}
          />
          <span className="rounded-md border px-2 py-1">
            Actor {session.actorId}
          </span>
        </div>

        {session.error ? (
          <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive text-sm">
            {session.error}
          </div>
        ) : null}

        <div className="min-h-0 overflow-y-auto rounded-md border">
          {session.messages.length === 0 ? (
            <div className="grid min-h-80 place-items-center px-4 text-center text-muted-foreground text-sm">
              Send a message to start the shared session stream.
            </div>
          ) : (
            <div className="grid gap-3 p-3">
              {session.messages.map((message) => (
                <MessageRow key={message.id} message={message} />
              ))}
            </div>
          )}
        </div>
      </section>

      <form className="grid gap-2 border-t pt-4" onSubmit={submitMessage}>
        <Textarea
          disabled={session.isSending}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
          placeholder="Ask the weather agent..."
          value={draft}
        />
        <div className="flex items-center justify-between gap-3">
          <p className="text-muted-foreground text-xs">
            Same session id means same stream for every connected tab.
          </p>
          <Button disabled={session.isSending || !draft.trim()} type="submit">
            {session.isSending ? "Sending" : "Send"}
          </Button>
        </div>
      </form>
    </main>
  );
}

function StatusDot({ active, label }: { active: boolean; label: string }) {
  return (
    <span className="inline-flex items-center gap-2 rounded-md border px-2 py-1">
      <span
        className={`size-2 rounded-full ${active ? "bg-emerald-500" : "bg-red-500"}`}
      />
      {label}
    </span>
  );
}

function MessageRow({
  message,
}: {
  message: ReturnType<typeof useAgentSession>["messages"][number];
}) {
  const isUser = message.role === "user";

  return (
    <article
      className={`grid gap-1 rounded-md border p-3 ${
        isUser ? "bg-muted/40" : "bg-background"
      }`}
    >
      <div className="flex items-center justify-between gap-3">
        <span className="font-medium text-xs uppercase tracking-wide">
          {isUser ? "user" : "weather-agent"}
        </span>
        <span className="text-muted-foreground text-xs">{message.role}</span>
      </div>
      <div className="space-y-2 text-sm leading-6">
        {message.parts.map((part, index) => (
          <MessagePart
            key={`${message.id}-${part.type}-${index.toString()}`}
            part={part}
          />
        ))}
      </div>
    </article>
  );
}

function MessagePart({
  part,
}: {
  part: ReturnType<typeof useAgentSession>["messages"][number]["parts"][number];
}) {
  if (part.type === "text") {
    return <p className="whitespace-pre-wrap">{part.content}</p>;
  }

  if (part.type === "tool-call" && part.name === "getWeather") {
    const toolPart = part as {
      arguments?: string;
      input?: { city?: string };
      output?: {
        city?: string;
        condition?: string;
        temperatureCelsius?: number;
      };
      state?: string;
    };

    return (
      <div className="rounded-md border bg-muted/30 px-3 py-2 text-xs">
        <div className="font-medium">getWeather</div>
        <div className="text-muted-foreground">
          {toolPart.output
            ? `${toolPart.output.city ?? "City"}: ${
                toolPart.output.condition ?? "unknown"
              }, ${toolPart.output.temperatureCelsius ?? "--"}C`
            : `Checking ${
                toolPart.input?.city ?? toolPart.arguments ?? "weather"
              } (${toolPart.state ?? "pending"})`}
        </div>
      </div>
    );
  }

  if (part.type === "tool-result") {
    return (
      <div className="rounded-md border bg-muted/30 px-3 py-2 text-xs">
        <div className="font-medium">tool result</div>
        <pre className="whitespace-pre-wrap text-muted-foreground">
          {part.content}
        </pre>
      </div>
    );
  }

  return (
    <div className="rounded-md border bg-muted/30 px-3 py-2 text-muted-foreground text-xs">
      {part.type}
    </div>
  );
}
