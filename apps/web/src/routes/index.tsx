import { createFileRoute } from "@tanstack/react-router";
import { ArrowUp, ChevronRight, Loader2, Menu, Zap } from "lucide-react";
import type { FormEvent } from "react";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";

import { ChatSidebar } from "@/components/chat-sidebar";
import { useAgentSession } from "@/hooks/use-agent-session";
import { useSessionHistory } from "@/hooks/use-session-history";

const searchSchema = z.object({
  session: z.string().default("demo"),
});

export const Route = createFileRoute("/")({
  component: ChatPage,
  validateSearch: searchSchema,
});

function ChatPage() {
  const { session: sessionId } = Route.useSearch();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  return (
    <>
      {/* Sidebar — desktop: always visible, mobile: overlay */}
      <div className="hidden w-60 shrink-0 border-border/50 border-r lg:block">
        <ChatSidebar currentSessionId={sessionId} />
      </div>

      {/* Mobile sidebar overlay */}
      {sidebarOpen && (
        <>
          <div
            className="fixed inset-0 z-40 bg-black/50 lg:hidden"
            onClick={() => setSidebarOpen(false)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setSidebarOpen(false);
              }
            }}
            role="button"
            tabIndex={-1}
          />
          <div className="fixed inset-y-0 left-0 z-50 w-64 border-border/50 border-r bg-background lg:hidden">
            <ChatSidebar
              currentSessionId={sessionId}
              onClose={() => setSidebarOpen(false)}
            />
          </div>
        </>
      )}

      {/* Main chat area — keyed on sessionId to force remount */}
      <ChatView
        key={sessionId}
        onOpenSidebar={() => setSidebarOpen(true)}
        sessionId={sessionId}
      />
    </>
  );
}

function ChatView({
  sessionId,
  onOpenSidebar,
}: {
  sessionId: string;
  onOpenSidebar: () => void;
}) {
  const session = useAgentSession(sessionId);
  const { visit } = useSessionHistory();
  const [draft, setDraft] = useState("");
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Track session visits
  // biome-ignore lint/correctness/useExhaustiveDependencies: visit is stable, sessionId is constant per mount
  useEffect(() => {
    visit(sessionId);
  }, [sessionId]);

  // Auto-scroll on new messages and streaming content
  const lastMessage = session.messages.at(-1);
  const scrollTrigger = `${session.messages.length}-${lastMessage?.parts.length ?? 0}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: scrollTrigger is an intentional change-detection trigger
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [scrollTrigger]);

  // Auto-focus textarea on mount
  useEffect(() => {
    textareaRef.current?.focus();
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const content = draft.trim();
    if (!content || session.isSending) {
      return;
    }
    setDraft("");
    await session.sendMessage(content);
  }

  const hasMessages = session.messages.length > 0;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* Top bar — mobile menu toggle */}
      <div className="flex shrink-0 items-center px-4 py-2 lg:hidden">
        <button
          className="flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          onClick={onOpenSidebar}
          type="button"
        >
          <Menu className="size-4" />
        </button>
      </div>

      {/* Messages area */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {hasMessages ? (
          <div className="mx-auto max-w-2xl px-4 py-6">
            <div className="space-y-5">
              {session.messages.map((message) => (
                <MessageRow key={message.id} message={message} />
              ))}

              {session.sessionGenerating && (
                <div className="flex items-center gap-2 py-1">
                  <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
                  <span className="text-muted-foreground text-xs">
                    Thinking...
                  </span>
                </div>
              )}
            </div>
            <div ref={messagesEndRef} />
          </div>
        ) : (
          <div className="flex h-full items-center justify-center">
            <div className="text-center">
              <div className="mx-auto mb-4 flex size-10 items-center justify-center rounded-xl bg-muted">
                <Zap className="size-5 text-muted-foreground" />
              </div>
              <p className="font-medium text-foreground text-sm">
                {session.isLoading ? "Loading..." : "Start a conversation"}
              </p>
              <p className="mt-1 text-muted-foreground text-xs">
                Session: {sessionId}
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Input area */}
      <div className="shrink-0 border-border/50 border-t bg-background">
        <div className="mx-auto max-w-2xl px-4 py-3">
          {session.error && (
            <div className="mb-2 rounded-lg bg-destructive/10 px-3 py-2 text-destructive text-xs">
              {session.error}
            </div>
          )}
          <form onSubmit={handleSubmit}>
            <div className="relative flex items-end rounded-xl border border-border/80 bg-muted/30 transition-colors focus-within:border-border focus-within:bg-muted/50">
              <textarea
                className="max-h-40 min-h-[44px] flex-1 resize-none bg-transparent px-4 py-3 text-sm leading-relaxed outline-none placeholder:text-muted-foreground/60"
                disabled={session.isSending}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
                placeholder="Send a message..."
                ref={textareaRef}
                rows={1}
                value={draft}
              />
              <button
                className="m-1.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-foreground text-background transition-opacity disabled:opacity-30"
                disabled={session.isSending || !draft.trim()}
                type="submit"
              >
                <ArrowUp className="size-4" />
              </button>
            </div>
          </form>
          <div className="mt-2 flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <span
                className={`size-1.5 rounded-full ${session.status === "connected" ? "bg-emerald-500" : "bg-muted-foreground/40"}`}
              />
              <span className="text-[10px] text-muted-foreground/60">
                {session.status === "connected" ? "Connected" : "Connecting..."}
              </span>
            </div>
            <span className="text-[10px] text-muted-foreground/40">
              {sessionId}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

function MessageRow({
  message,
}: {
  message: ReturnType<typeof useAgentSession>["messages"][number];
}) {
  const isUser = message.role === "user";

  return (
    <div className={`flex ${isUser ? "justify-end" : "justify-start"}`}>
      <div
        className={`max-w-[85%] ${
          isUser
            ? "rounded-2xl rounded-br-md bg-foreground px-4 py-2.5 text-background"
            : "w-full"
        }`}
      >
        <div className="space-y-2 text-sm leading-relaxed">
          {message.parts.map((part, index) => (
            <MessagePart
              isUser={isUser}
              key={`${message.id}-${part.type}-${index.toString()}`}
              part={part}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

function MessagePart({
  part,
  isUser,
}: {
  part: ReturnType<typeof useAgentSession>["messages"][number]["parts"][number];
  isUser: boolean;
}) {
  if (part.type === "text") {
    return (
      <p className={`whitespace-pre-wrap ${isUser ? "" : "text-foreground"}`}>
        {part.content}
      </p>
    );
  }

  if (part.type === "tool-call") {
    return <ToolCallPart part={part} />;
  }

  return null;
}

/* ── Tool call accordion with tabs ───────────────────────── */

function ToolCallPart({
  part,
}: {
  part: ReturnType<typeof useAgentSession>["messages"][number]["parts"][number];
}) {
  const toolPart = part as {
    name: string;
    arguments?: string;
    output?: Record<string, unknown>;
  };
  const { name, output } = toolPart;
  const input = toolPart.arguments
    ? (JSON.parse(toolPart.arguments) as Record<string, unknown>)
    : undefined;
  const isComplete = !!output;

  const [expanded, setExpanded] = useState(!isComplete);
  const [activeTab, setActiveTab] = useState<"input" | "result">("input");
  const wasComplete = useRef(isComplete);

  useEffect(() => {
    if (isComplete && !wasComplete.current) {
      setActiveTab("result");
      const timer = setTimeout(() => setExpanded(false), 1200);
      wasComplete.current = true;
      return () => clearTimeout(timer);
    }
    wasComplete.current = isComplete;
  }, [isComplete]);

  const resolvedTab =
    activeTab === "result" && !isComplete ? "input" : activeTab;

  return (
    <div className="overflow-hidden rounded-lg border border-border/40 font-mono text-[11px] leading-relaxed">
      {/* Accordion header */}
      <button
        className="flex w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-muted/30"
        onClick={() => setExpanded((prev) => !prev)}
        type="button"
      >
        {isComplete ? (
          <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" />
        ) : (
          <Loader2 className="size-3 shrink-0 animate-spin text-muted-foreground" />
        )}
        <span className="flex-1 font-medium text-muted-foreground">
          {camelToWords(name)}
        </span>
        <ChevronRight
          className={`size-3 text-muted-foreground/50 transition-transform duration-200 ${
            expanded ? "rotate-90" : ""
          }`}
        />
      </button>

      {/* Collapsible body */}
      <div
        className="grid transition-[grid-template-rows] duration-200 ease-out"
        style={{ gridTemplateRows: expanded ? "1fr" : "0fr" }}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="border-border/30 border-t">
            {/* Tab bar */}
            <div className="flex gap-0 border-border/20 border-b px-3">
              <ToolTab
                active={resolvedTab === "input"}
                onClick={() => setActiveTab("input")}
              >
                Input
              </ToolTab>
              {isComplete && (
                <ToolTab
                  active={resolvedTab === "result"}
                  onClick={() => setActiveTab("result")}
                >
                  Result
                </ToolTab>
              )}
            </div>

            {/* Tab content */}
            <div className="max-h-[200px] overflow-y-auto">
              {resolvedTab === "input" && <PropertyTree data={input} />}
              {resolvedTab === "result" && isComplete && (
                <PropertyTree data={output} />
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function ToolTab({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: string;
}) {
  return (
    <button
      className={`relative px-2.5 py-1.5 text-[10px] uppercase tracking-widest transition-colors ${
        active
          ? "text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-px after:bg-foreground"
          : "text-muted-foreground/50 hover:text-muted-foreground"
      }`}
      onClick={onClick}
      type="button"
    >
      {children}
    </button>
  );
}

/* ── Recursive property rendering ────────────────────────── */

function PropertyTree({ data }: { data?: Record<string, unknown> }) {
  if (!data || Object.keys(data).length === 0) {
    return <p className="px-3 py-2 text-muted-foreground/40 italic">No data</p>;
  }
  return (
    <div className="space-y-0.5 px-3 py-2">
      {Object.entries(data).map(([key, value]) => (
        <PropertyNode depth={0} key={key} label={key} value={value} />
      ))}
    </div>
  );
}

function PropertyNode({
  label,
  value,
  depth,
}: {
  label: string;
  value: unknown;
  depth: number;
}) {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return (
      <div>
        <span className="text-muted-foreground/60">{camelToWords(label)}</span>
        <div className="mt-0.5 ml-3 space-y-0.5 border-border/30 border-l pl-2.5">
          {Object.entries(value as Record<string, unknown>).map(([k, v]) => (
            <PropertyNode depth={depth + 1} key={k} label={k} value={v} />
          ))}
        </div>
      </div>
    );
  }

  if (
    Array.isArray(value) &&
    value.length > 0 &&
    typeof value[0] === "object"
  ) {
    return (
      <div>
        <span className="text-muted-foreground/60">{camelToWords(label)}</span>
        <div className="mt-0.5 ml-3 space-y-0.5 border-border/30 border-l pl-2.5">
          {(value as Record<string, unknown>[]).map((item, i) => (
            <PropertyNode
              depth={depth + 1}
              key={i.toString()}
              label={`${i}`}
              value={item}
            />
          ))}
        </div>
      </div>
    );
  }

  // Multiline code block for code-like keys
  if (typeof value === "string" && isCodeKey(label) && value.includes("\n")) {
    return (
      <div>
        <span className="text-muted-foreground/60">{camelToWords(label)}</span>
        <pre className="mt-1 overflow-x-auto rounded border border-border/20 bg-muted/30 p-2 text-[11px] text-foreground/80 leading-relaxed">
          <code>{value}</code>
        </pre>
      </div>
    );
  }

  return (
    <div className="flex gap-2">
      <span className="shrink-0 text-muted-foreground/60">
        {camelToWords(label)}
      </span>
      <TypedValue value={value} />
    </div>
  );
}

function TypedValue({ value }: { value: unknown }) {
  if (value == null) {
    return <span className="text-muted-foreground/30">null</span>;
  }
  if (typeof value === "string") {
    return <span className="text-foreground/70">{value}</span>;
  }
  if (typeof value === "number") {
    return <span className="text-chart-1">{value.toLocaleString()}</span>;
  }
  if (typeof value === "boolean") {
    return <span className="text-primary">{value ? "true" : "false"}</span>;
  }
  if (Array.isArray(value)) {
    return (
      <span className="text-foreground/70">
        {value.length === 0 ? "[]" : value.join(", ")}
      </span>
    );
  }
  return <span className="text-foreground/60">{JSON.stringify(value)}</span>;
}

const CODE_KEY_PATTERN =
  /code|script|query|sql|html|css|json|xml|yaml|template|snippet|source|command|shell|bash/i;

function isCodeKey(key: string): boolean {
  return CODE_KEY_PATTERN.test(key);
}

function camelToWords(s: string): string {
  return s
    .replace(/([A-Z])/g, " $1")
    .trim()
    .toLowerCase();
}
