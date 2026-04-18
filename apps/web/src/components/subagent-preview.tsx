import { type CreateSubagentOutput, deriveSubagentId } from "@rekn/contracts";

import { AgentProgress } from "@/components/agent-progress";
import { useSessionStatus } from "@/lib/session-status";
import { cn } from "@/lib/utils";

export function SubagentToolCall({
  tasks,
  parentSessionId,
  toolCallId,
  output,
  onSelectAgent,
  blocking,
}: {
  tasks: { task: string }[];
  parentSessionId: string;
  toolCallId?: string;
  output?: CreateSubagentOutput;
  onSelectAgent?: (agentId: string) => void;
  blocking: boolean;
}) {
  if (!toolCallId) {
    return null;
  }

  const finalStatuses = new Map(
    (output?.agents ?? []).map((a) => [a.agentId, a.status])
  );

  const agents = tasks.map((t, i) => {
    const agentId = deriveSubagentId(parentSessionId, toolCallId, i);
    return {
      agentId,
      task: t.task,
      declaredStatus: finalStatuses.get(agentId) ?? ("running" as const),
    };
  });

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2 font-mono text-[9.5px] text-muted-foreground/45 uppercase tracking-[0.18em]">
        <span>spawn</span>
        <span className="text-muted-foreground/25">·</span>
        <span className="tabular-nums">{agents.length}</span>
        <ModeBadge blocking={blocking} />
        <div className="ml-1 h-px flex-1 bg-border/30" />
      </div>

      <div className="space-y-1.5">
        {agents.map((agent) => (
          <SubagentCard
            agentId={agent.agentId}
            declaredStatus={agent.declaredStatus}
            key={agent.agentId}
            onSelect={onSelectAgent}
            task={agent.task}
          />
        ))}
      </div>
    </div>
  );
}

function ModeBadge({ blocking }: { blocking: boolean }) {
  const color = blocking ? "var(--signal)" : "oklch(0.72 0.11 235)";
  const label = blocking ? "blocking" : "async";
  return (
    <span
      className="ml-1 inline-flex items-center gap-1 font-mono text-[9.5px] tracking-[0.14em]"
      style={{ color }}
    >
      <span className="size-1 rounded-full" style={{ background: color }} />
      {label}
    </span>
  );
}

type CardVisualStatus = "running" | "completed" | "error" | "stuck" | "pending";

function resolveCardStatus({
  declaredStatus,
  isRunning,
  isStuck,
  lifecycleStatus,
  lastStatus,
}: {
  declaredStatus: "running" | "completed";
  isRunning: boolean;
  isStuck: boolean;
  lifecycleStatus?: "running" | "idle" | "error";
  lastStatus?: "ok" | "error" | "cancelled";
}): CardVisualStatus {
  if (isStuck) {
    return "stuck";
  }
  if (isRunning) {
    return "running";
  }
  if (lifecycleStatus === "error" || lastStatus === "error") {
    return "error";
  }
  if (declaredStatus === "completed" || lifecycleStatus === "idle") {
    return "completed";
  }
  return "pending";
}

function accentFor(visual: CardVisualStatus): string {
  if (visual === "completed") {
    return "var(--ok)";
  }
  if (visual === "running") {
    return "var(--signal)";
  }
  if (visual === "error" || visual === "stuck") {
    return "var(--err)";
  }
  return "oklch(1 0 0 / 0.2)";
}

function SubagentCard({
  agentId,
  task,
  declaredStatus,
  onSelect,
}: {
  agentId: string;
  task: string;
  declaredStatus: "running" | "completed";
  onSelect?: (agentId: string) => void;
}) {
  const { status, lastStatus, isRunning, isStuck } = useSessionStatus(agentId);
  const visual = resolveCardStatus({
    declaredStatus,
    isRunning,
    isStuck,
    lifecycleStatus: status,
    lastStatus,
  });
  const accent = accentFor(visual);

  return (
    <button
      className={cn(
        "group relative flex w-full items-center gap-2.5 overflow-hidden",
        "rounded-md border border-border/40 bg-surface-1/60 py-2 pr-2.5 pl-3",
        "text-left font-mono text-[12px] transition-colors",
        "hover:border-border/70 hover:bg-surface-1/90"
      )}
      onClick={() => onSelect?.(agentId)}
      type="button"
    >
      <span
        aria-hidden="true"
        className="absolute inset-y-0 left-0 w-[2px]"
        style={{ background: accent }}
      />
      <StatusGlyph visual={visual} />
      <span className="min-w-0 flex-1 truncate text-foreground/90">{task}</span>
      <span className="shrink-0 text-[10px] text-muted-foreground/45 tabular-nums">
        {agentId.slice(-8)}
      </span>
      <span className="shrink-0 text-[10px] text-muted-foreground/25 transition-all group-hover:translate-x-0.5 group-hover:text-muted-foreground/60">
        →
      </span>
    </button>
  );
}

function StatusGlyph({ visual }: { visual: CardVisualStatus }) {
  if (visual === "running") {
    return <AgentProgress size={10} />;
  }
  if (visual === "completed") {
    return (
      <span
        className="inline-flex size-3 shrink-0 items-center justify-center text-[10px] leading-none"
        style={{ color: "var(--ok)" }}
      >
        ✓
      </span>
    );
  }
  if (visual === "error" || visual === "stuck") {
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
      aria-hidden="true"
      className="size-1.5 shrink-0 rounded-full"
      style={{ background: "oklch(1 0 0 / 0.2)" }}
    />
  );
}
