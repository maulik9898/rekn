import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Loader2, Menu } from "lucide-react";
import { Suspense, useEffect, useRef, useState } from "react";
import { z } from "zod";

import { AgentProgress } from "@/components/agent-progress";
import { Composer } from "@/components/chat/composer";
import { MessageRow } from "@/components/chat/message-row";
import { ChatSidebar } from "@/components/chat-sidebar";
import { StreamDebugPanel } from "@/components/stream-debug-panel";
import {
  type AgentSessionState,
  useAgentSession,
} from "@/hooks/use-agent-session";
import { useSessionHistory } from "@/hooks/use-session-history";
import { newSessionId, stripSessionPrefix } from "@/lib/session-id";

const searchSchema = z.object({
  session: z.string().default("demo"),
});

export const Route = createFileRoute("/")({
  component: ChatPage,
  validateSearch: searchSchema,
});

function ChatPage() {
  const { session: sessionId } = Route.useSearch();
  const navigate = useNavigate();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key === "k") {
        e.preventDefault();
        navigate({ to: "/", search: { session: newSessionId() } });
      } else if (mod && e.key === "\\") {
        e.preventDefault();
        setSidebarCollapsed((v) => !v);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate]);

  return (
    <>
      {!sidebarCollapsed && (
        <div className="hidden w-60 shrink-0 border-border/50 border-r lg:block">
          <ChatSidebar currentSessionId={sessionId} />
        </div>
      )}

      {sidebarOpen && (
        <>
          <div
            className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm lg:hidden"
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

      <Suspense fallback={<ChatBootShell sessionId={sessionId} />}>
        <ChatView
          key={sessionId}
          onOpenSidebar={() => setSidebarOpen(true)}
          sessionId={sessionId}
        />
      </Suspense>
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
  return (
    <ChatViewBody
      onOpenSidebar={onOpenSidebar}
      session={session}
      sessionId={sessionId}
    />
  );
}

function ChatViewBody({
  sessionId,
  session,
  onOpenSidebar,
}: {
  sessionId: string;
  session: AgentSessionState;
  onOpenSidebar: () => void;
}) {
  const { visit } = useSessionHistory();
  const navigate = useNavigate();
  const [debugOpen, setDebugOpen] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: visit is stable, sessionId is constant per mount
  useEffect(() => {
    visit(sessionId);
  }, [sessionId]);

  const handleSelectAgent = (agentId: string) => {
    navigate({ to: "/", search: { session: agentId } });
  };

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key === ".") {
        e.preventDefault();
        setDebugOpen((v) => !v);
      } else if (e.key === "Escape" && debugOpen) {
        setDebugOpen(false);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [debugOpen]);

  const lastMessage = session.messages.at(-1);
  const scrollTrigger = `${session.messages.length}-${lastMessage?.parts.length ?? 0}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: scrollTrigger is an intentional change-detection trigger
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [scrollTrigger]);

  const hasMessages = session.messages.length > 0;

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1">
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <SessionHeader
          connectionStatus={session.status}
          onOpenSidebar={onOpenSidebar}
          sessionId={sessionId}
          turnActive={session.turnActive}
        />

        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
          {hasMessages ? (
            <div className="mx-auto max-w-3xl space-y-6 px-6 py-8">
              {session.messages.map((message, idx) => {
                const isLast = idx === session.messages.length - 1;
                return (
                  <MessageRow
                    isStreaming={
                      isLast && session.turnActive && message.role !== "user"
                    }
                    key={message.id}
                    message={message}
                    onSelectAgent={handleSelectAgent}
                    parentSessionId={sessionId}
                  />
                );
              })}
              {session.turnActive && <StreamingIndicator />}
              <div ref={messagesEndRef} />
            </div>
          ) : (
            <EmptyState sessionId={sessionId} />
          )}
        </div>

        <div className="shrink-0">
          <Composer
            debugOpen={debugOpen}
            errorText={session.error}
            isSending={session.isSending}
            onSend={async (text) => {
              await session.sendMessage(text);
            }}
            onToggleDebug={() => setDebugOpen((v) => !v)}
            turnActive={session.turnActive}
          />
        </div>
      </div>

      {debugOpen && import.meta.env.DEV && (
        <StreamDebugPanel
          onClose={() => setDebugOpen(false)}
          sessionId={sessionId}
        />
      )}
    </div>
  );
}

function SessionHeader({
  sessionId,
  turnActive,
  connectionStatus,
  onOpenSidebar,
}: {
  sessionId: string;
  turnActive: boolean;
  connectionStatus: string;
  onOpenSidebar: () => void;
}) {
  const shortId = stripSessionPrefix(sessionId);

  return (
    <div className="relative shrink-0 border-border/50 border-b">
      {turnActive && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute bottom-0 left-0 h-px w-full overflow-hidden"
        >
          <div
            className="h-full w-1/3 animate-scan"
            style={{
              background:
                "linear-gradient(90deg, transparent, var(--signal) 50%, transparent)",
            }}
          />
        </div>
      )}
      <div className="flex items-center justify-between gap-2 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-muted hover:text-foreground lg:hidden"
            onClick={onOpenSidebar}
            type="button"
          >
            <Menu className="size-4" />
          </button>
          <span className="font-mono text-[10px] text-muted-foreground/40 uppercase tracking-[0.14em]">
            session
          </span>
          <span className="truncate font-mono text-[11.5px] text-foreground/80 tabular-nums">
            {shortId}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <StatusPill
            active={turnActive}
            connecting={connectionStatus !== "connected"}
          />
        </div>
      </div>
    </div>
  );
}

function StatusPill({
  active,
  connecting,
}: {
  active: boolean;
  connecting: boolean;
}) {
  if (connecting && !active) {
    return (
      <div className="flex items-center gap-1.5 font-mono text-[10px] text-muted-foreground/50">
        <Loader2 className="size-2.5 animate-spin" />
        <span>connecting</span>
      </div>
    );
  }
  if (active) {
    return (
      <div
        className="flex items-center gap-1.5 rounded-sm px-1.5 py-0.5 font-mono text-[10px]"
        style={{
          background: "var(--signal-soft)",
          color: "var(--signal)",
        }}
      >
        <AgentProgress size="sm" />
        <span>streaming</span>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-1.5 font-mono text-[10px] text-muted-foreground/40">
      <span
        className="size-1.5 rounded-full"
        style={{ background: "var(--ok)" }}
      />
      <span>ready</span>
    </div>
  );
}

function EmptyState({ sessionId }: { sessionId: string }) {
  const shortId = stripSessionPrefix(sessionId);
  return (
    <div className="flex h-full items-center justify-center px-6">
      <div className="w-full max-w-sm font-mono">
        <div className="flex items-baseline gap-3 border-border/40 border-b pb-3">
          <span className="text-[11px] text-muted-foreground/40 uppercase tracking-[0.22em]">
            session
          </span>
          <span className="text-[12px] text-foreground/70 tabular-nums">
            {shortId}
          </span>
          <span className="ml-auto text-[10px] text-[var(--ok)] tabular-nums">
            ready
          </span>
        </div>
        <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[11px]">
          <dt className="text-muted-foreground/40 uppercase tracking-[0.18em]">
            tools
          </dt>
          <dd className="text-muted-foreground/80">6 available</dd>
          <dt className="text-muted-foreground/40 uppercase tracking-[0.18em]">
            runtime
          </dt>
          <dd className="text-muted-foreground/80">
            typescript sandbox · subagents
          </dd>
          <dt className="text-muted-foreground/40 uppercase tracking-[0.18em]">
            status
          </dt>
          <dd className="text-muted-foreground/80">awaiting input</dd>
        </dl>
        <p className="mt-6 text-[11px] text-muted-foreground/40 leading-relaxed">
          type a prompt below and press{" "}
          <kbd className="text-foreground/70">↵</kbd>.
        </p>
      </div>
    </div>
  );
}

function ChatBootShell({ sessionId }: { sessionId: string }) {
  const shortId = stripSessionPrefix(sessionId);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="shrink-0 border-border/50 border-b">
        <div className="flex items-center justify-between gap-2 px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="font-mono text-[10px] text-muted-foreground/40 uppercase tracking-[0.14em]">
              session
            </span>
            <span className="truncate font-mono text-[11.5px] text-foreground/80 tabular-nums">
              {shortId}
            </span>
          </div>
          <div className="flex items-center gap-1.5 font-mono text-[10px] text-muted-foreground/50">
            <Loader2 className="size-2.5 animate-spin" />
            <span>connecting</span>
          </div>
        </div>
      </div>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
        <MessagesLoadingSkeleton />
      </div>
    </div>
  );
}

function MessagesLoadingSkeleton() {
  return (
    <div className="mx-auto max-w-2xl space-y-3 px-6 py-8">
      {[0, 1, 2].map((i) => (
        <div className="flex gap-3" key={i.toString()}>
          <div
            className={`h-3 rounded-full bg-muted/50 ${i === 1 ? "w-40" : i === 0 ? "w-64" : "w-52"}`}
          />
          <div className="h-3 w-20 rounded-full bg-muted/30" />
        </div>
      ))}
    </div>
  );
}

function StreamingIndicator() {
  return (
    <div className="mt-6 flex items-center gap-2 font-mono text-[10.5px] text-muted-foreground/50">
      <AgentProgress size="md" />
      <span>streaming response</span>
      <span className="animate-caret">▍</span>
    </div>
  );
}
