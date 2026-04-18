import { ArrowUp, Loader2, Square, Terminal } from "lucide-react";
import type { FormEvent, KeyboardEvent } from "react";
import { useEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";

export interface ComposerProps {
  debugOpen: boolean;
  errorText?: string | null;
  isSending: boolean;
  onSend: (text: string) => Promise<void> | void;
  onStop?: () => void;
  onToggleDebug: () => void;
  turnActive: boolean;
}

export function Composer({
  onSend,
  onStop,
  isSending,
  turnActive,
  debugOpen,
  onToggleDebug,
  errorText,
}: ComposerProps) {
  const [value, setValue] = useState("");
  const [focused, setFocused] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    textareaRef.current?.focus();
  }, []);

  const trimmed = value.trim();
  const canSend = trimmed.length > 0 && !turnActive;

  async function handleSubmit(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (!canSend) {
      return;
    }
    const text = trimmed;
    setValue("");
    await onSend(text);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      // biome-ignore lint/complexity/noVoid: intentional fire-and-forget
      void handleSubmit();
    }
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pt-2 pb-5">
      {errorText && (
        <div
          className="mb-2 flex items-center gap-2 border-destructive/30 border-l-2 bg-destructive/5 px-3 py-1.5 font-mono text-[11px]"
          style={{ color: "var(--err)" }}
        >
          <span className="shrink-0 text-[10px] uppercase tracking-[0.18em] opacity-70">
            error
          </span>
          <span className="truncate">{errorText}</span>
        </div>
      )}

      <form onSubmit={handleSubmit}>
        <div
          className={cn(
            "group relative flex overflow-hidden",
            "rounded-lg border bg-surface-1",
            "transition-all duration-150",
            focused
              ? "border-[oklch(0.82_0.17_60/0.55)] bg-surface-2 shadow-[0_0_0_3px_oklch(0.82_0.17_60/0.08),0_8px_24px_-12px_oklch(0_0_0/0.5)]"
              : "border-border/60 hover:border-border/90"
          )}
        >
          {/* Left prompt glyph — aligned to first line of textarea */}
          <div
            aria-hidden="true"
            className={cn(
              "flex shrink-0 select-none items-start pr-0 pl-3.5",
              "font-mono text-[15px] leading-[1.55] transition-colors",
              focused
                ? "text-[var(--signal)]"
                : "text-muted-foreground/50 group-hover:text-muted-foreground/80"
            )}
            style={{ paddingTop: "12px", paddingBottom: "12px" }}
          >
            <span className="inline-block translate-y-[-1px]">›</span>
          </div>

          <textarea
            className={cn(
              "block w-full resize-none bg-transparent",
              "py-3 pr-2 pl-2.5",
              "font-sans text-[14px] text-foreground leading-[1.55] tracking-tight",
              "placeholder:text-muted-foreground/30",
              "outline-none focus:outline-none",
              "field-sizing-content max-h-48 min-h-[48px]"
            )}
            onBlur={() => setFocused(false)}
            onChange={(e) => setValue(e.currentTarget.value)}
            onFocus={() => setFocused(true)}
            onKeyDown={handleKeyDown}
            placeholder="Ask Rekn to do anything"
            ref={textareaRef}
            rows={1}
            value={value}
          />

          {/* Right action cluster — flush to bottom */}
          <div className="flex shrink-0 items-center gap-1 self-end p-1.5">
            <button
              aria-label="Toggle stream debug"
              className={cn(
                "flex size-7 items-center justify-center rounded-md transition-colors",
                debugOpen
                  ? "bg-muted/70 text-foreground"
                  : "text-muted-foreground/40 hover:bg-muted/40 hover:text-foreground"
              )}
              onClick={onToggleDebug}
              title="stream debug ⌘."
              type="button"
            >
              <Terminal className="size-3.5" />
            </button>

            {turnActive && onStop ? (
              <button
                aria-label="Stop"
                className={cn(
                  "flex size-7 items-center justify-center rounded-md",
                  "bg-[var(--err)]/15 text-[var(--err)] transition-colors",
                  "hover:bg-[var(--err)]/25 active:scale-95"
                )}
                onClick={onStop}
                type="button"
              >
                <Square className="size-3 fill-current" />
              </button>
            ) : (
              <button
                aria-label="Send"
                className={cn(
                  "flex size-7 items-center justify-center rounded-md transition-all",
                  canSend
                    ? "bg-[var(--signal)] text-[var(--primary-foreground)] shadow-[0_0_12px_-2px_oklch(0.82_0.17_60/0.6)] hover:brightness-110 active:scale-95"
                    : "bg-muted/40 text-muted-foreground/30"
                )}
                disabled={!canSend}
                type="submit"
              >
                {isSending ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <ArrowUp className="size-3.5" strokeWidth={2.75} />
                )}
              </button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
}
