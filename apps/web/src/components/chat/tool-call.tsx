import {
  CreateSubagentInputSchema,
  type CreateSubagentOutput,
} from "@rekn/contracts";
import { useState } from "react";

import { CodeBlock } from "@/components/ai-elements/code-block";
import { SubagentToolCall } from "@/components/subagent-preview";
import { cn } from "@/lib/utils";

interface ToolPart {
  arguments?: string;
  id?: string;
  name: string;
  output?: Record<string, unknown>;
}

interface ExecuteTypescriptOutput {
  error?: { message: string; name?: string; line?: number };
  logs?: string[];
  result?: unknown;
  success?: boolean;
}

export function ToolCall({
  part,
  parentSessionId,
  onSelectAgent,
}: {
  part: ToolPart;
  parentSessionId: string;
  onSelectAgent?: (agentId: string) => void;
}) {
  const input = safeJsonParse(part.arguments);

  if (part.name === "createSubagent" && input) {
    const parsed = CreateSubagentInputSchema.safeParse(input);
    if (parsed.success) {
      return (
        <SubagentToolCall
          blocking={parsed.data.blocking === true}
          onSelectAgent={onSelectAgent}
          output={part.output as CreateSubagentOutput | undefined}
          parentSessionId={parentSessionId}
          tasks={parsed.data.tasks}
          toolCallId={part.id}
        />
      );
    }
  }

  if (part.name === "execute_typescript") {
    return (
      <SandboxCall
        input={input as { typescriptCode?: string } | undefined}
        output={part.output as ExecuteTypescriptOutput | undefined}
      />
    );
  }

  return <LogLineCall input={input} part={part} />;
}

// ─── Log-line generic tool call ──────────────────────────────────────────

type Status = "running" | "ok" | "error";

function statusOf(part: ToolPart): Status {
  if (!part.output) {
    return "running";
  }
  const err = extractError(part.output);
  return err ? "error" : "ok";
}

function LogLineCall({
  part,
  input,
}: {
  part: ToolPart;
  input?: Record<string, unknown>;
}) {
  const [open, setOpen] = useState(false);
  const status = statusOf(part);
  const err = extractError(part.output);
  const summary = summarizeIO(input, part.output);
  const accent = accentFor(status);

  return (
    <ToolShell accent={accent} open={open}>
      <button
        className={cn(
          "group/tool relative flex w-full items-center gap-2.5 py-2 pr-2.5 pl-3 text-left font-mono text-[12px] transition-colors",
          open ? "bg-transparent" : "hover:bg-muted/10"
        )}
        onClick={() => setOpen((v) => !v)}
        type="button"
      >
        <StatusMark status={status} />
        <span className="shrink-0 font-semibold text-[12.5px] text-foreground tracking-tight">
          {part.name}
        </span>
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-muted-foreground/65",
            status === "error" && "text-[var(--err)]/85"
          )}
        >
          {status === "running"
            ? summary || "running…"
            : err
              ? err
              : summary || "ok"}
        </span>
        <span
          className={cn(
            "shrink-0 text-[9px] text-muted-foreground/35 uppercase tracking-[0.18em] transition-transform",
            open && "rotate-90"
          )}
        >
          ▸
        </span>
      </button>

      {open && (
        <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 border-border/30 border-t py-2 pr-2 pl-3 font-mono">
          {input !== undefined && (
            <>
              <span className="pt-0.5 font-semibold text-[9px] text-muted-foreground/55 uppercase tracking-[0.18em]">
                in
              </span>
              <pre className="scrollbar-thin overflow-x-auto text-[11px] text-muted-foreground/85">
                {tryStringify(input)}
              </pre>
            </>
          )}
          {part.output !== undefined && (
            <>
              <span
                className="pt-0.5 font-semibold text-[9px] uppercase tracking-[0.18em]"
                style={{ color: err ? "var(--err)" : "var(--ok)" }}
              >
                {err ? "err" : "out"}
              </span>
              <pre
                className={cn(
                  "scrollbar-thin overflow-x-auto text-[11px]",
                  err ? "text-[var(--err)]/90" : "text-foreground/90"
                )}
              >
                {tryStringify(part.output)}
              </pre>
            </>
          )}
        </div>
      )}
    </ToolShell>
  );
}

function accentFor(status: Status): string {
  if (status === "running") {
    return "var(--signal)";
  }
  if (status === "error") {
    return "var(--err)";
  }
  return "var(--ok)";
}

function ToolShell({
  accent,
  open,
  children,
}: {
  accent: string;
  open: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "relative overflow-hidden rounded-md border bg-surface-1/60 transition-colors",
        open ? "border-border/70" : "border-border/40 hover:border-border/60"
      )}
    >
      <span
        aria-hidden="true"
        className="absolute inset-y-0 left-0 w-[2px]"
        style={{ background: accent }}
      />
      {children}
    </div>
  );
}

function StatusMark({ status }: { status: Status }) {
  if (status === "running") {
    return (
      <span className="relative inline-flex size-2 shrink-0 items-center justify-center">
        <span
          className="absolute size-2 animate-ping rounded-full opacity-60"
          style={{ background: "var(--signal)" }}
        />
        <span
          className="relative size-1.5 rounded-full"
          style={{ background: "var(--signal)" }}
        />
      </span>
    );
  }
  if (status === "error") {
    return (
      <span
        className="inline-flex size-3 shrink-0 items-center justify-center font-bold text-[11px] leading-none"
        style={{ color: "var(--err)" }}
      >
        ×
      </span>
    );
  }
  return (
    <span
      className="inline-flex size-3 shrink-0 items-center justify-center text-[10px] leading-none"
      style={{ color: "var(--ok)" }}
    >
      ✓
    </span>
  );
}

function summarizeIO(
  input?: Record<string, unknown>,
  output?: Record<string, unknown>
): string {
  if (output && typeof output === "object") {
    const primary = pickPrimary(output);
    if (primary) {
      return primary;
    }
  }
  if (input && typeof input === "object") {
    const entries = Object.entries(input);
    if (entries.length === 0) {
      return "";
    }
    return entries
      .map(([k, v]) => `${k}: ${scalarToString(v)}`)
      .slice(0, 3)
      .join(" · ");
  }
  return "";
}

function pickPrimary(obj: Record<string, unknown>): string | undefined {
  const preferred = ["result", "value", "summary", "text", "output", "data"];
  for (const key of preferred) {
    const v = obj[key];
    const s = scalarToString(v);
    if (s) {
      return s;
    }
  }
  const entries = Object.entries(obj).filter(
    ([k]) => !["success", "error"].includes(k)
  );
  if (entries.length === 1) {
    return scalarToString(entries[0][1]);
  }
  return undefined;
}

function scalarToString(value: unknown): string {
  if (value == null) {
    return "";
  }
  if (typeof value === "string") {
    return value.length > 120 ? `${value.slice(0, 120)}…` : value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return "[]";
    }
    if (value.every((v) => typeof v !== "object")) {
      return value.slice(0, 4).join(", ");
    }
    return `[${value.length}]`;
  }
  return "";
}

// ─── Typescript sandbox ──────────────────────────────────────────────────

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: renders many discrete sandbox-output shapes
function SandboxCall({
  input,
  output,
}: {
  input?: { typescriptCode?: string };
  output?: ExecuteTypescriptOutput;
}) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"code" | "logs" | "result" | "error">("code");
  const code = input?.typescriptCode ?? "";
  const hasLogs = !!output?.logs && output.logs.length > 0;
  const hasResult = output && "result" in output && output.result !== undefined;
  const err = output?.error;

  const status: Status = err ? "error" : output ? "ok" : "running";
  const accent = accentFor(status);

  const summary = err
    ? err.message
    : hasResult
      ? scalarToString(output?.result)
      : output
        ? "ok"
        : "running…";

  const tabs: { id: typeof tab; label: string; count?: number }[] = [
    { id: "code", label: "code" },
  ];
  if (hasLogs) {
    tabs.push({ id: "logs", label: "logs", count: output?.logs?.length });
  }
  if (hasResult) {
    tabs.push({ id: "result", label: "result" });
  }
  if (err) {
    tabs.push({ id: "error", label: "error" });
  }

  return (
    <ToolShell accent={accent} open={open}>
      <button
        className={cn(
          "group/tool relative flex w-full items-center gap-2.5 py-2 pr-2.5 pl-3 text-left font-mono text-[12px] transition-colors",
          open ? "bg-transparent" : "hover:bg-muted/10"
        )}
        onClick={() => setOpen((v) => !v)}
        type="button"
      >
        <StatusMark status={status} />
        <span className="shrink-0 font-semibold text-[12.5px] text-foreground tracking-tight">
          execute_typescript
        </span>
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-muted-foreground/65",
            status === "error" && "text-[var(--err)]/85"
          )}
        >
          {summary}
        </span>
        <span
          className={cn(
            "shrink-0 text-[9px] text-muted-foreground/35 uppercase tracking-[0.18em] transition-transform",
            open && "rotate-90"
          )}
        >
          ▸
        </span>
      </button>

      {open && (
        <div className="border-border/30 border-t pr-2 pb-2 pl-3">
          <div className="flex items-center gap-3 border-border/30 border-b pt-1 pb-1">
            {tabs.map((t) => (
              <button
                className={cn(
                  "py-0.5 font-mono text-[10px] uppercase tracking-[0.16em] transition-colors",
                  tab === t.id
                    ? "text-foreground"
                    : "text-muted-foreground/40 hover:text-muted-foreground/80"
                )}
                key={t.id}
                onClick={() => setTab(t.id)}
                type="button"
              >
                {t.label}
                {t.count !== undefined && (
                  <span className="ml-1 text-muted-foreground/40">
                    [{t.count}]
                  </span>
                )}
              </button>
            ))}
          </div>

          <div className="pt-2">
            {tab === "code" && (
              <CodeBlock
                className="border-0 bg-transparent"
                code={code || "// (empty)"}
                language="typescript"
              />
            )}
            {tab === "logs" && hasLogs && (
              <pre className="scrollbar-thin max-h-[260px] overflow-auto font-mono text-[11px] text-foreground/80">
                {output?.logs?.join("\n")}
              </pre>
            )}
            {tab === "result" && hasResult && (
              <pre className="scrollbar-thin max-h-[260px] overflow-auto font-mono text-[11px] text-foreground/85">
                {tryStringify(output?.result)}
              </pre>
            )}
            {tab === "error" && err && (
              <div
                className="space-y-1 font-mono text-[11px]"
                style={{ color: "var(--err)" }}
              >
                <div className="text-[9.5px] uppercase tracking-[0.16em] opacity-70">
                  {err.name ?? "error"}
                  {err.line === undefined ? "" : ` · line ${err.line}`}
                </div>
                <pre className="scrollbar-thin overflow-auto whitespace-pre-wrap">
                  {err.message}
                </pre>
              </div>
            )}
          </div>
        </div>
      )}
    </ToolShell>
  );
}

// ─── Helpers ─────────────────────────────────────────────────────────────

function tryStringify(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function safeJsonParse(input?: string): Record<string, unknown> | undefined {
  if (!input) {
    return undefined;
  }
  try {
    return JSON.parse(input) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function extractError(output?: Record<string, unknown>): string | undefined {
  if (!output) {
    return undefined;
  }
  if (typeof output.error === "string") {
    return output.error;
  }
  if (output.error && typeof output.error === "object") {
    const e = output.error as { message?: string };
    return e.message;
  }
  return undefined;
}
