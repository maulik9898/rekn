import { Link, useNavigate } from "@tanstack/react-router";
import { X } from "lucide-react";
import { useMemo, useState } from "react";

import { AgentProgress } from "@/components/agent-progress";
import { useSessionHistory } from "@/hooks/use-session-history";
import { newSessionId, stripSessionPrefix } from "@/lib/session-id";
import { useSessionStatus } from "@/lib/session-status";
import { cn } from "@/lib/utils";

type SessionBucket = "today" | "yesterday" | "week" | "older";

interface GroupedSession {
  id: string;
  lastVisited: number;
}

const BUCKET_LABELS: Record<SessionBucket, string> = {
  today: "today",
  yesterday: "yesterday",
  week: "this week",
  older: "earlier",
};

function bucketOf(ts: number): SessionBucket {
  const now = Date.now();
  const dayMs = 86_400_000;
  const diff = now - ts;
  if (diff < dayMs) {
    return "today";
  }
  if (diff < 2 * dayMs) {
    return "yesterday";
  }
  if (diff < 7 * dayMs) {
    return "week";
  }
  return "older";
}

function shortId(id: string): string {
  const stripped = stripSessionPrefix(id);
  return stripped.length > 10 ? stripped.slice(0, 10) : stripped;
}

function relativeTime(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 60_000) {
    return "now";
  }
  if (diff < 3_600_000) {
    return `${Math.floor(diff / 60_000)}m`;
  }
  if (diff < 86_400_000) {
    return `${Math.floor(diff / 3_600_000)}h`;
  }
  return `${Math.floor(diff / 86_400_000)}d`;
}

export function ChatSidebar({
  currentSessionId,
  onClose,
}: {
  currentSessionId: string;
  onClose?: () => void;
}) {
  const { sessions, remove } = useSessionHistory();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    if (!query.trim()) {
      return sessions;
    }
    const q = query.toLowerCase();
    return sessions.filter((s) => s.id.toLowerCase().includes(q));
  }, [sessions, query]);

  const grouped = useMemo(() => {
    const buckets: Record<SessionBucket, GroupedSession[]> = {
      today: [],
      yesterday: [],
      week: [],
      older: [],
    };
    for (const s of filtered) {
      buckets[bucketOf(s.lastVisited)].push(s);
    }
    return (["today", "yesterday", "week", "older"] as SessionBucket[])
      .map((k) => ({ bucket: k, items: buckets[k] }))
      .filter((g) => g.items.length > 0);
  }, [filtered]);

  function handleNewSession() {
    navigate({ to: "/", search: { session: newSessionId() } });
    onClose?.();
  }

  function handleDelete(event: React.MouseEvent, sessionId: string) {
    event.preventDefault();
    event.stopPropagation();
    remove(sessionId);
    if (sessionId === currentSessionId && sessions.length > 1) {
      const next = sessions.find((s) => s.id !== sessionId);
      if (next) {
        navigate({ to: "/", search: { session: next.id } });
      }
    }
  }

  return (
    <div className="flex h-full flex-col font-mono">
      {/* Masthead */}
      <div className="flex shrink-0 items-center justify-between px-4 pt-5 pb-4">
        <div className="flex items-baseline gap-2">
          <span className="font-mono font-semibold text-[14px] text-foreground lowercase tracking-[-0.01em]">
            rekn
          </span>
          <span className="font-mono text-[9.5px] text-muted-foreground/40 uppercase tracking-[0.22em]">
            / console
          </span>
        </div>
        {onClose && (
          <button
            className="flex size-6 items-center justify-center text-muted-foreground transition-colors hover:text-foreground lg:hidden"
            onClick={onClose}
            type="button"
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>

      {/* New + search combined as a single bar */}
      <div className="shrink-0 border-border/40 border-y">
        <button
          className={cn(
            "flex w-full items-center gap-2 border-border/40 border-b px-4 py-2.5",
            "font-mono text-[11.5px] tracking-tight transition-colors",
            "text-foreground/90 hover:bg-muted/20"
          )}
          onClick={handleNewSession}
          type="button"
        >
          <span className="text-muted-foreground/40">{">"}</span>
          <span className="flex-1 text-left">new session</span>
          <span className="font-mono text-[10px] text-muted-foreground/40">
            ⌘K
          </span>
        </button>

        <div className="relative flex items-center px-4 py-2">
          <span className="mr-2 font-mono text-[11px] text-muted-foreground/30">
            /
          </span>
          <input
            className="min-w-0 flex-1 bg-transparent font-mono text-[11px] text-foreground tracking-tight outline-none placeholder:text-muted-foreground/30"
            onChange={(e) => setQuery(e.currentTarget.value)}
            placeholder="filter"
            type="text"
            value={query}
          />
          {query && (
            <button
              className="flex size-4 items-center justify-center text-muted-foreground/40 hover:text-foreground"
              onClick={() => setQuery("")}
              type="button"
            >
              <X className="size-2.5" />
            </button>
          )}
        </div>
      </div>

      {/* Session list */}
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
        {filtered.length === 0 ? (
          <div className="px-4 py-10">
            {sessions.length === 0 ? (
              <div className="font-mono text-[10.5px] text-muted-foreground/40 leading-relaxed">
                <p>no sessions on record.</p>
                <p className="mt-1 text-muted-foreground/30">
                  press ⌘K to begin.
                </p>
              </div>
            ) : (
              <p className="font-mono text-[10.5px] text-muted-foreground/40">
                no matches.
              </p>
            )}
          </div>
        ) : (
          <div className="py-2">
            {grouped.map((group) => (
              <div className="mb-2" key={group.bucket}>
                <div className="flex items-center gap-3 px-4 py-1">
                  <span className="font-mono text-[9.5px] text-muted-foreground/50 uppercase tracking-[0.22em]">
                    {BUCKET_LABELS[group.bucket]}
                  </span>
                  <div className="h-px flex-1 bg-border/30" />
                  <span className="font-mono text-[9.5px] text-muted-foreground/35 tabular-nums">
                    {String(group.items.length).padStart(2, "0")}
                  </span>
                </div>
                <div>
                  {group.items.map((session) => {
                    const isActive = session.id === currentSessionId;
                    return (
                      <SidebarSessionRow
                        id={session.id}
                        isActive={isActive}
                        key={session.id}
                        lastVisited={session.lastVisited}
                        onClose={onClose}
                        onDelete={(e) => handleDelete(e, session.id)}
                      />
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Footer — strict grid of shortcuts */}
      <div className="shrink-0 border-border/40 border-t px-4 py-3 font-mono text-[10px] text-muted-foreground/40">
        <div className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 tabular-nums">
          <span>new</span>
          <span>⌘K</span>
          <span>debug</span>
          <span>⌘.</span>
          <span>sidebar</span>
          <span>⌘\</span>
        </div>
      </div>
    </div>
  );
}

function statusGlyph({
  isRunning,
  isStuck,
  lastStatus,
}: {
  isRunning: boolean;
  isStuck: boolean;
  lastStatus?: "ok" | "error" | "cancelled";
}): { glyph: string; color: string } {
  if (isRunning) {
    return { glyph: "●", color: "var(--signal)" };
  }
  if (isStuck) {
    return { glyph: "!", color: "var(--err)" };
  }
  if (lastStatus === "error") {
    return { glyph: "×", color: "var(--err)" };
  }
  if (lastStatus === "cancelled") {
    return { glyph: "∅", color: "oklch(1 0 0 / 0.3)" };
  }
  if (lastStatus === "ok") {
    return { glyph: "·", color: "oklch(1 0 0 / 0.4)" };
  }
  return { glyph: "·", color: "oklch(1 0 0 / 0.2)" };
}

function SidebarSessionRow({
  id,
  lastVisited,
  isActive,
  onClose,
  onDelete,
}: {
  id: string;
  lastVisited: number;
  isActive: boolean;
  onClose?: () => void;
  onDelete: (event: React.MouseEvent) => void;
}) {
  const { isRunning, isStuck, lastStatus } = useSessionStatus(id);
  const { glyph, color } = statusGlyph({ isRunning, isStuck, lastStatus });

  return (
    <Link
      className={cn(
        "group relative flex items-center px-4 py-1.5 font-mono text-[11px] transition-colors",
        isActive
          ? "bg-muted/30 text-foreground"
          : "text-muted-foreground/80 hover:bg-muted/15 hover:text-foreground"
      )}
      onClick={() => onClose?.()}
      search={{ session: id }}
      to="/"
    >
      <span
        aria-hidden="true"
        className="mr-2 w-3 shrink-0 text-center text-[11px] tabular-nums"
      >
        {isActive ? (
          <span className="text-[var(--signal)]">▸</span>
        ) : (
          <span className="text-muted-foreground/30"> </span>
        )}
      </span>

      <span
        aria-hidden="true"
        className="mr-2 flex size-3 shrink-0 items-center justify-center text-[10px]"
      >
        {isRunning && !isStuck ? (
          <AgentProgress size={9} />
        ) : (
          <span style={{ color }}>{glyph}</span>
        )}
      </span>

      <span className="min-w-0 flex-1 truncate tabular-nums">
        {shortId(id)}
      </span>

      <span className="relative ml-2 flex h-4 w-10 shrink-0 items-center justify-end">
        <span className="absolute inset-0 flex items-center justify-end text-[10px] text-muted-foreground/35 tabular-nums transition-opacity group-hover:opacity-0">
          {relativeTime(lastVisited)}
        </span>
        <button
          aria-label="Remove session"
          className="absolute inset-0 flex items-center justify-end text-muted-foreground/40 opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100"
          onClick={onDelete}
          type="button"
        >
          <X className="size-3" />
        </button>
      </span>
    </Link>
  );
}
