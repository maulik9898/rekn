import { getEventMeta } from "@orpc/client";
import type { StreamChunk } from "@tanstack/ai";
import { Check, Copy, Search, Terminal, X } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { AgentProgress } from "@/components/agent-progress";
import { isRestateIdlePullTimeout } from "@/lib/restate-stream-errors";
import { client } from "@/utils/orpc";

/* ---------------------------------------------------------------------------
 * Event type config — each AG-UI event type maps to a group + tone. Visual
 * treatment is driven from the type's own name (dot.case rendering, phase
 * leaf highlight, lifecycle glyph) so we don't need to hand-author labels.
 * ------------------------------------------------------------------------- */

type Tone = "signal" | "ok" | "warn" | "err" | "info" | "neutral";

interface TypeCfg {
  group: string;
  tone: Tone;
}

const TYPE_CFG: Record<string, TypeCfg> = {
  MESSAGES_SNAPSHOT: { group: "snapshot", tone: "neutral" },
  RUN_STARTED: { group: "run", tone: "info" },
  RUN_FINISHED: { group: "run", tone: "info" },
  RUN_ERROR: { group: "run", tone: "err" },
  TEXT_MESSAGE_START: { group: "text", tone: "ok" },
  TEXT_MESSAGE_CONTENT: { group: "text", tone: "ok" },
  TEXT_MESSAGE_END: { group: "text", tone: "ok" },
  TOOL_CALL_START: { group: "tool", tone: "warn" },
  TOOL_CALL_ARGS: { group: "tool", tone: "warn" },
  TOOL_CALL_END: { group: "tool", tone: "warn" },
  STEP_FINISHED: { group: "step", tone: "info" },
  CUSTOM: { group: "custom", tone: "signal" },
};

const FALLBACK_CFG: TypeCfg = { group: "other", tone: "neutral" };
const STREAM_RETRY_DELAY_MS = 500;

const GROUPS: { key: string; label: string; tone: Tone }[] = [
  { key: "snapshot", label: "snap", tone: "neutral" },
  { key: "run", label: "run", tone: "info" },
  { key: "text", label: "text", tone: "ok" },
  { key: "tool", label: "tool", tone: "warn" },
  { key: "step", label: "step", tone: "info" },
  { key: "custom", label: "event", tone: "signal" },
];

function toneColor(tone: Tone): string {
  switch (tone) {
    case "signal":
      return "var(--signal)";
    case "ok":
      return "var(--ok)";
    case "warn":
      return "var(--warn)";
    case "err":
      return "var(--err)";
    case "info":
      return "oklch(0.72 0.11 235)";
    default:
      return "oklch(0.62 0.005 60)";
  }
}

function cfgFor(type: string): TypeCfg {
  return TYPE_CFG[type] ?? FALLBACK_CFG;
}

/* Render an event type name as `namespace.leaf` so the lifecycle phase
 * (start/end/content/args/error/finished) is always the last segment and
 * can be highlighted independently. CUSTOM events use their `.name` field,
 * which is already human-written (e.g. `turn:status`). */
function splitEventName(
  event: StreamEvent,
  type: string
): { prefix: string; leaf: string } {
  if (type === "CUSTOM") {
    const name = String(event.name ?? "event");
    const colon = name.lastIndexOf(":");
    if (colon > 0) {
      return {
        prefix: `${name.slice(0, colon)}.`,
        leaf: name.slice(colon + 1),
      };
    }
    return { prefix: "", leaf: name };
  }
  const lower = type.toLowerCase().replace(/_/g, ".");
  const lastDot = lower.lastIndexOf(".");
  if (lastDot === -1) {
    return { prefix: "", leaf: lower };
  }
  return {
    prefix: `${lower.slice(0, lastDot)}.`,
    leaf: lower.slice(lastDot + 1),
  };
}

function glyphFor(leaf: string): string {
  if (leaf === "started" || leaf === "start") {
    return "▸";
  }
  if (leaf === "finished" || leaf === "end") {
    return "■";
  }
  if (leaf === "error") {
    return "⨯";
  }
  if (leaf === "snapshot") {
    return "⊙";
  }
  if (leaf === "content" || leaf === "args") {
    return "·";
  }
  return "◆";
}

/* ---------------------------------------------------------------------------
 * Helpers
 * ------------------------------------------------------------------------- */

type StreamEvent = Record<string, unknown>;

function fmtDelta(ms: number): string {
  if (ms < 1000) {
    return `${ms}ms`;
  }
  if (ms < 60_000) {
    return `${(ms / 1000).toFixed(1)}s`;
  }
  return `${(ms / 60_000).toFixed(1)}m`;
}

function previewCustom(e: StreamEvent): string {
  const n = e.name as string;
  const v = e.value as Record<string, unknown> | undefined;
  if (n === "turn:status") {
    return `${n} → ${v?.status}`;
  }
  return n ?? "";
}

function previewRun(e: StreamEvent): string {
  const parts: string[] = [];
  if (e.model) {
    parts.push(String(e.model));
  }
  if (e.finishReason) {
    parts.push(String(e.finishReason));
  }
  return parts.join(" · ");
}

function clip(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

function preview(e: StreamEvent): string {
  const t = String(e.type ?? "");
  if (t === "CUSTOM") {
    return previewCustom(e);
  }
  if (t === "TOOL_CALL_ARGS") {
    const d = e.delta as string | undefined;
    if (d) {
      return clip(d.replace(/\s+/g, " "), 80);
    }
    return (e.toolName as string) ?? "";
  }
  if (t.startsWith("TOOL_CALL")) {
    return (e.toolName as string) ?? "";
  }
  if (t === "TEXT_MESSAGE_CONTENT") {
    const d = e.delta as string | undefined;
    return d ? clip(d, 80) : "";
  }
  if (t === "MESSAGES_SNAPSHOT") {
    const m = e.messages as unknown[] | undefined;
    return m ? `${m.length} message${m.length === 1 ? "" : "s"}` : "";
  }
  if (t.startsWith("RUN")) {
    return previewRun(e);
  }
  if (t.startsWith("TEXT_MESSAGE")) {
    return (e.role as string) ?? "";
  }
  return "";
}

/* ---------------------------------------------------------------------------
 * Data hook
 * ------------------------------------------------------------------------- */

function wait(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let timeout: number;
    const onAbort = () => {
      window.clearTimeout(timeout);
      resolve();
    };
    timeout = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function streamEventFromChunk(
  chunk: StreamChunk,
  fallbackOffset: string | undefined
): { event: StreamEvent; offset: string | undefined } {
  const event = chunk as unknown as StreamEvent;
  const offset = getEventMeta(chunk)?.id ?? fallbackOffset;
  return {
    event: offset ? { ...event, offset } : event,
    offset,
  };
}

async function consumeStreamEvents({
  onConnected,
  onEvent,
  sessionId,
  signal,
  startOffset,
}: {
  onConnected: () => void;
  onEvent: (event: StreamEvent) => void;
  sessionId: string;
  signal: AbortSignal;
  startOffset: string | undefined;
}): Promise<string | undefined> {
  let offset = startOffset;
  const stream = await client.subscribeAgentSessionStream(
    { sessionId, offset },
    { signal }
  );
  onConnected();

  for await (const chunk of stream as AsyncIterable<StreamChunk>) {
    if (signal.aborted) {
      return offset;
    }
    const next = streamEventFromChunk(chunk, offset);
    offset = next.offset;
    onEvent(next.event);
  }

  return offset;
}

function reportStreamError(err: unknown): void {
  if (!isRestateIdlePullTimeout(err)) {
    console.warn("[stream-debug] subscribe failed", err);
  }
}

async function runStreamEventSubscription({
  onIdle,
  onEvent,
  sessionId,
  signal,
}: {
  onIdle: () => void;
  onEvent: (event: StreamEvent) => void;
  sessionId: string;
  signal: AbortSignal;
}): Promise<void> {
  let offset: string | undefined;

  while (!signal.aborted) {
    try {
      offset = await consumeStreamEvents({
        onConnected: onIdle,
        onEvent,
        sessionId,
        signal,
        startOffset: offset,
      });
    } catch (err) {
      if (signal.aborted) {
        return;
      }
      reportStreamError(err);
    } finally {
      if (!signal.aborted) {
        onIdle();
      }
    }

    await wait(STREAM_RETRY_DELAY_MS, signal);
  }
}

function useStreamEvents(sessionId: string) {
  const [events, setEvents] = useState<StreamEvent[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    runStreamEventSubscription({
      onIdle: () => setLoading(false),
      onEvent: (event) => setEvents((current) => [...current, event]),
      sessionId,
      signal: controller.signal,
    }).catch((err: unknown) => {
      if (!controller.signal.aborted) {
        reportStreamError(err);
        setLoading(false);
      }
    });
    return () => {
      controller.abort();
    };
  }, [sessionId]);

  return { events, loading };
}

/* ---------------------------------------------------------------------------
 * Main panel
 * ------------------------------------------------------------------------- */

export function StreamDebugPanel({
  sessionId,
  onClose,
}: {
  sessionId: string;
  onClose: () => void;
}) {
  const { events, loading } = useStreamEvents(sessionId);
  const [hiddenGroups, setHiddenGroups] = useState<Set<string>>(
    new Set(["snapshot"])
  );
  const [search, setSearch] = useState("");
  const [autoScroll, setAutoScroll] = useState(true);
  const endRef = useRef<HTMLDivElement>(null);

  const baseTs = useMemo(() => {
    for (const e of events) {
      if (typeof e.timestamp === "number") {
        return e.timestamp;
      }
    }
    return 0;
  }, [events]);

  const filtered = useMemo(() => {
    const q = search.toLowerCase();
    return events
      .map((event, i) => ({ event, idx: i }))
      .filter(({ event }) => {
        const cfg = cfgFor(String(event.type ?? ""));
        if (hiddenGroups.has(cfg.group)) {
          return false;
        }
        if (q) {
          return JSON.stringify(event).toLowerCase().includes(q);
        }
        return true;
      });
  }, [events, hiddenGroups, search]);

  const filteredCount = filtered.length;
  // biome-ignore lint/correctness/useExhaustiveDependencies: filteredCount is an intentional change-detection trigger
  useEffect(() => {
    if (autoScroll) {
      endRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [filteredCount, autoScroll]);

  const groupCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const e of events) {
      const g = cfgFor(String(e.type ?? "")).group;
      counts[g] = (counts[g] ?? 0) + 1;
    }
    return counts;
  }, [events]);

  const totalSpanMs = useMemo(() => {
    if (events.length < 2) {
      return 0;
    }
    let first = 0;
    let last = 0;
    for (const e of events) {
      const ts = typeof e.timestamp === "number" ? e.timestamp : 0;
      if (ts > 0) {
        if (first === 0) {
          first = ts;
        }
        last = ts;
      }
    }
    return last - first;
  }, [events]);

  const toggleGroup = (group: string) =>
    setHiddenGroups((prev) => {
      const next = new Set(prev);
      if (next.has(group)) {
        next.delete(group);
      } else {
        next.add(group);
      }
      return next;
    });

  return (
    <div className="flex w-[520px] shrink-0 animate-slide-in flex-col border-border/50 border-l bg-background font-mono">
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between border-border/50 border-b px-4 py-2.5">
        <div className="flex items-center gap-2">
          <Terminal className="size-3.5" style={{ color: "var(--signal)" }} />
          <span className="font-medium font-sans text-[13px] text-foreground tracking-tight">
            Stream
          </span>
          <span className="font-mono text-[10px] text-muted-foreground/40 tabular-nums">
            {events.length} events
            {totalSpanMs > 0 ? ` · ${fmtDelta(totalSpanMs)}` : ""}
          </span>
        </div>
        <button
          className="flex size-6 items-center justify-center rounded-md text-muted-foreground/60 transition-colors hover:bg-muted hover:text-foreground"
          onClick={onClose}
          title="Close (Esc)"
          type="button"
        >
          <X className="size-3.5" />
        </button>
      </div>

      {/* Filters */}
      <div className="flex shrink-0 items-center gap-3 border-border/50 border-b px-3 py-1.5">
        <div className="flex items-center gap-0.5">
          {GROUPS.map((g) => {
            const on = !hiddenGroups.has(g.key);
            const count = groupCounts[g.key] ?? 0;
            const color = toneColor(g.tone);
            return (
              <button
                className="group/chip relative flex items-baseline gap-1 px-1.5 py-1 font-mono text-[10.5px] transition-colors"
                key={g.key}
                onClick={() => toggleGroup(g.key)}
                type="button"
              >
                <span
                  style={{
                    color: on ? color : "oklch(1 0 0 / 0.2)",
                    letterSpacing: "0.02em",
                  }}
                >
                  {g.label}
                </span>
                <span
                  className="text-[9.5px] tabular-nums"
                  style={{
                    color: on
                      ? `color-mix(in oklab, ${color} 65%, transparent)`
                      : "oklch(1 0 0 / 0.15)",
                  }}
                >
                  {count}
                </span>
                <span
                  aria-hidden="true"
                  className="absolute inset-x-1 bottom-0 h-[1.5px] rounded-t-sm transition-all"
                  style={{
                    background: on ? color : "transparent",
                    opacity: on ? 0.85 : 0,
                  }}
                />
              </button>
            );
          })}
        </div>
        <div className="flex-1" />
        <div className="relative">
          <Search className="absolute top-1/2 left-1.5 size-3 -translate-y-1/2 text-muted-foreground/30" />
          <input
            className="h-6 w-36 rounded-sm border border-border/60 bg-surface-1 pr-2 pl-6 font-mono text-[10.5px] text-foreground outline-none transition-colors placeholder:text-muted-foreground/30 focus:border-border"
            onChange={(e) => setSearch(e.target.value)}
            placeholder="filter"
            type="text"
            value={search}
          />
        </div>
      </div>

      {/* Event list */}
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
        {loading ? (
          <Empty>
            <AgentProgress size="sm" />
            <span>connecting</span>
          </Empty>
        ) : filtered.length === 0 ? (
          <Empty>
            <span>{events.length === 0 ? "no events" : "no matches"}</span>
          </Empty>
        ) : (
          <>
            {filtered.map(({ event, idx }) => (
              <EventRow baseTs={baseTs} event={event} key={idx} />
            ))}
            <div ref={endRef} />
          </>
        )}
      </div>

      {/* Footer */}
      <div className="flex shrink-0 items-center justify-between border-border/50 border-t px-4 py-1.5">
        <button
          className="flex items-center gap-1.5 font-mono text-[10px] transition-colors"
          onClick={() => setAutoScroll((v) => !v)}
          style={{
            color: autoScroll ? "var(--signal)" : "oklch(0.55 0.005 60)",
            letterSpacing: "0.04em",
          }}
          type="button"
        >
          <span
            className="size-1.5 rounded-full"
            style={{
              background: autoScroll ? "var(--signal)" : "oklch(0.4 0.005 60)",
              boxShadow: autoScroll
                ? "0 0 6px color-mix(in oklab, var(--signal) 55%, transparent)"
                : "none",
            }}
          />
          follow
        </button>
        <span className="font-mono text-[10px] text-muted-foreground/40 tabular-nums">
          <span className="text-foreground/70">{filtered.length}</span>
          <span className="opacity-40"> / </span>
          <span>{events.length}</span>
        </span>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------------
 * Event row
 * ------------------------------------------------------------------------- */

function EventRow({ event, baseTs }: { event: StreamEvent; baseTs: number }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const type = String(event.type ?? "UNKNOWN");
  const cfg = cfgFor(type);
  const color = toneColor(cfg.tone);
  const ts = typeof event.timestamp === "number" ? event.timestamp : 0;
  const delta = ts > 0 && baseTs > 0 ? ts - baseTs : null;
  const prev = preview(event);
  const { prefix, leaf } = splitEventName(event, type);
  const glyph = glyphFor(leaf);

  const copy = useCallback(() => {
    navigator.clipboard.writeText(JSON.stringify(event, null, 2));
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  }, [event]);

  return (
    <div
      className="group/row relative"
      style={{
        background: open
          ? "color-mix(in oklab, var(--surface-1) 60%, transparent)"
          : undefined,
      }}
    >
      {/* Group rail — continuous colored stripe in the left margin */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-0 w-[2px]"
        style={{
          background: `color-mix(in oklab, ${color} ${open ? 75 : 45}%, transparent)`,
        }}
      />

      <button
        className="flex w-full items-center gap-2 py-[4px] pr-2 pl-3 text-left transition-colors hover:bg-muted/15"
        onClick={() => setOpen((v) => !v)}
        type="button"
      >
        {/* Phase glyph */}
        <span
          aria-hidden="true"
          className="w-3 shrink-0 text-center font-mono text-[10px] leading-[1]"
          style={{
            color: `color-mix(in oklab, ${color} 85%, transparent)`,
          }}
        >
          {glyph}
        </span>

        {/* Event name — namespace dimmed, phase leaf tone-colored */}
        <span className="shrink-0 font-mono text-[11px] leading-[16px]">
          {prefix && <span className="text-muted-foreground/45">{prefix}</span>}
          <span
            className="font-medium"
            style={{ color, letterSpacing: "-0.005em" }}
          >
            {leaf}
          </span>
        </span>

        {/* Payload preview — secondary, truncates */}
        <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-muted-foreground/55">
          {prev}
        </span>

        {/* Copy button — hover-reveal, anchored before timestamp */}
        <span
          aria-label="Copy event JSON"
          className="flex size-4 shrink-0 items-center justify-center rounded-sm opacity-0 transition-all hover:bg-muted/40 group-hover/row:opacity-100"
          onClick={(e) => {
            e.stopPropagation();
            copy();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.stopPropagation();
              copy();
            }
          }}
          role="button"
          tabIndex={-1}
        >
          {copied ? (
            <Check className="size-2.5" style={{ color: "var(--ok)" }} />
          ) : (
            <Copy className="size-2.5 text-muted-foreground/55" />
          )}
        </span>

        {/* Timestamp — fixed-width right rail, faint */}
        {delta === null ? (
          <span className="w-14 shrink-0" />
        ) : (
          <span className="w-14 shrink-0 text-right font-mono text-[10px] text-muted-foreground/40 tabular-nums">
            +{fmtDelta(delta)}
          </span>
        )}
      </button>

      {open && (
        <div
          className="overflow-x-auto border-border/30 border-t py-1.5 pr-3 pl-6"
          style={{
            background:
              "color-mix(in oklab, var(--background) 60%, var(--surface-1))",
          }}
        >
          <JsonNode depth={0} value={event} />
        </div>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------------------
 * JSON tree — collapsible, syntax-colored with theme tokens
 * ------------------------------------------------------------------------- */

const JSON_COLORS = {
  key: "var(--signal)",
  string: "var(--ok)",
  number: "var(--warn)",
  boolean: "oklch(0.72 0.11 235)",
  null: "oklch(0.48 0.005 60)",
  bracket: "oklch(0.45 0.005 60)",
};

function JsonNode({
  value,
  depth,
  label,
}: {
  value: unknown;
  depth: number;
  label?: string;
}) {
  const [collapsed, setCollapsed] = useState(depth >= 2);

  const prefix = label != null && (
    <>
      <span style={{ color: JSON_COLORS.key }}>"{label}"</span>
      <span style={{ color: JSON_COLORS.bracket }}>: </span>
    </>
  );

  if (value === null || value === undefined) {
    return (
      <div className="text-[10.5px]">
        {prefix}
        <span style={{ color: JSON_COLORS.null }}>null</span>
      </div>
    );
  }

  if (typeof value === "boolean") {
    return (
      <div className="text-[10.5px]">
        {prefix}
        <span style={{ color: JSON_COLORS.boolean }}>{String(value)}</span>
      </div>
    );
  }

  if (typeof value === "number") {
    return (
      <div className="text-[10.5px] tabular-nums">
        {prefix}
        <span style={{ color: JSON_COLORS.number }}>{value}</span>
      </div>
    );
  }

  if (typeof value === "string") {
    return (
      <div className="text-[10.5px]">
        {prefix}
        <span
          className="whitespace-pre-wrap break-words"
          style={{ color: JSON_COLORS.string }}
        >
          "{value}"
        </span>
      </div>
    );
  }

  if (Array.isArray(value)) {
    if (value.length === 0) {
      return (
        <div className="text-[10.5px]">
          {prefix}
          <span style={{ color: JSON_COLORS.bracket }}>[]</span>
        </div>
      );
    }
    return (
      <div className="text-[10.5px]">
        {prefix}
        <Toggler
          collapsed={collapsed}
          count={value.length}
          onToggle={() => setCollapsed((v) => !v)}
          wrapper="[]"
        />
        {!collapsed && (
          <Indent>
            {value.map((item, i) => (
              <JsonNode
                depth={depth + 1}
                key={`arr-${i.toString()}`}
                label={undefined}
                value={item}
              />
            ))}
          </Indent>
        )}
        {!collapsed && <span style={{ color: JSON_COLORS.bracket }}>]</span>}
      </div>
    );
  }

  if (typeof value === "object") {
    const entries = Object.entries(value);
    if (entries.length === 0) {
      return (
        <div className="text-[10.5px]">
          {prefix}
          <span style={{ color: JSON_COLORS.bracket }}>{"{}"}</span>
        </div>
      );
    }
    return (
      <div className="text-[10.5px]">
        {prefix}
        <Toggler
          collapsed={collapsed}
          count={entries.length}
          onToggle={() => setCollapsed((v) => !v)}
          wrapper="{}"
        />
        {!collapsed && (
          <Indent>
            {entries.map(([k, v]) => (
              <JsonNode depth={depth + 1} key={k} label={k} value={v} />
            ))}
          </Indent>
        )}
        {!collapsed && (
          <span style={{ color: JSON_COLORS.bracket }}>{"}"}</span>
        )}
      </div>
    );
  }

  return (
    <div className="text-[10.5px]">
      {prefix}
      <span className="text-foreground/70">{String(value)}</span>
    </div>
  );
}

function Toggler({
  collapsed,
  onToggle,
  wrapper,
  count,
}: {
  collapsed: boolean;
  onToggle: () => void;
  wrapper: "[]" | "{}";
  count: number;
}) {
  const [open, close] = wrapper === "[]" ? ["[", "]"] : ["{", "}"];
  return (
    <button
      className="cursor-pointer"
      onClick={onToggle}
      style={{ color: JSON_COLORS.bracket }}
      type="button"
    >
      {collapsed ? (
        <span>
          ▸ {open}
          <span className="text-muted-foreground/50">{count}</span>
          {close}
        </span>
      ) : (
        <span>▾ {open}</span>
      )}
    </button>
  );
}

function Indent({ children }: { children: ReactNode }) {
  return (
    <div className="ml-3 border-border/40 border-l">
      <div className="pl-2">{children}</div>
    </div>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center gap-2 font-mono text-[11px] text-muted-foreground/50">
      {children}
    </div>
  );
}
