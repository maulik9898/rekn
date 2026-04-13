import { Link, useNavigate } from "@tanstack/react-router";
import { MessageSquare, Plus, Trash2, X } from "lucide-react";

import { useSessionHistory } from "@/hooks/use-session-history";

export function ChatSidebar({
  currentSessionId,
  onClose,
}: {
  currentSessionId: string;
  onClose?: () => void;
}) {
  const { sessions, remove } = useSessionHistory();
  const navigate = useNavigate();

  function handleNewSession() {
    const id = `session-${crypto.randomUUID().slice(0, 8)}`;
    navigate({ to: "/", search: { session: id } });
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
    <div className="flex h-full flex-col bg-muted/30">
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between px-3 py-3">
        <span className="font-medium text-foreground text-xs tracking-wide">
          Sessions
        </span>
        <div className="flex items-center gap-1">
          <button
            className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            onClick={handleNewSession}
            title="New session"
            type="button"
          >
            <Plus className="size-4" />
          </button>
          {onClose && (
            <button
              className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground lg:hidden"
              onClick={onClose}
              type="button"
            >
              <X className="size-4" />
            </button>
          )}
        </div>
      </div>

      {/* Session list */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {sessions.length === 0 ? (
          <p className="px-2 py-4 text-center text-[11px] text-muted-foreground/60">
            No sessions yet
          </p>
        ) : (
          <div className="space-y-0.5">
            {sessions.map((session) => {
              const isActive = session.id === currentSessionId;
              return (
                <Link
                  className={`group flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs transition-colors ${
                    isActive
                      ? "bg-muted text-foreground"
                      : "text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                  }`}
                  key={session.id}
                  onClick={() => onClose?.()}
                  search={{ session: session.id }}
                  to="/"
                >
                  <MessageSquare className="size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{session.id}</span>
                  <button
                    className="flex size-5 shrink-0 items-center justify-center rounded opacity-0 transition-opacity hover:bg-muted-foreground/20 group-hover:opacity-100"
                    onClick={(e) => handleDelete(e, session.id)}
                    title="Remove"
                    type="button"
                  >
                    <Trash2 className="size-3" />
                  </button>
                </Link>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
