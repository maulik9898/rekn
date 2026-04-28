import {
  SUBAGENT_RESULT_PART_TYPE,
  type SubagentResultPart,
  SubagentResultPartSchema,
} from "@rekn/contracts";
import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ChatProse } from "@/components/chat/prose";
import { ToolCall } from "@/components/chat/tool-call";
import type { AgentSessionState } from "@/hooks/use-agent-session";
import { cn } from "@/lib/utils";

type MessagePart = AgentSessionState["messages"][number]["parts"][number];
type ToolCallRenderablePart = Extract<MessagePart, { type: "tool-call" }> & {
  output?: Record<string, unknown>;
};
type ToolResultRenderablePart = Extract<MessagePart, { type: "tool-result" }>;

export function MessageRow({
  message,
  parentSessionId,
  onSelectAgent,
  isStreaming,
}: {
  message: AgentSessionState["messages"][number];
  parentSessionId: string;
  onSelectAgent?: (agentId: string) => void;
  isStreaming: boolean;
}) {
  const subagentResult = findSubagentResultPart(
    message.parts as { type: string }[]
  );

  if (subagentResult) {
    return (
      <SubagentResultCard
        agentId={subagentResult.agentId}
        onSelectAgent={onSelectAgent}
        result={subagentResult.result}
        task={subagentResult.task}
      />
    );
  }

  const isUser = message.role === "user";
  const userText = isUser ? gatherText(message.parts) : "";
  const toolResultsById = isUser
    ? undefined
    : buildToolResultsById(message.parts);

  if (isUser) {
    return (
      <div className="group flex w-full animate-slide-in flex-col items-end gap-1">
        <div
          className={cn(
            "relative max-w-[85%] overflow-hidden",
            "rounded-lg border border-[oklch(0.82_0.17_60/0.2)]",
            "bg-[oklch(0.82_0.17_60/0.08)]",
            "px-4 py-2.5",
            "shadow-[0_1px_0_0_oklch(1_0_0/0.03)_inset]"
          )}
        >
          <div
            aria-hidden="true"
            className="absolute inset-y-0 right-0 w-[2px]"
            style={{
              background:
                "linear-gradient(to bottom, transparent, var(--signal) 30%, var(--signal) 70%, transparent)",
            }}
          />
          <div className="space-y-2 text-[14.5px] text-foreground/95 leading-[1.55] tracking-tight">
            {message.parts.map((part, idx) => (
              <PartRenderer
                isStreaming={isStreaming}
                isUser
                key={`${message.id}-${part.type}-${idx.toString()}`}
                onSelectAgent={onSelectAgent}
                parentSessionId={parentSessionId}
                part={part}
              />
            ))}
          </div>
        </div>
        {userText && (
          <div className="flex items-center gap-2 pr-1 font-mono text-[9.5px] text-muted-foreground/35 uppercase tracking-[0.18em]">
            <span>you</span>
            <CopyInlineAction text={userText} />
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="w-full animate-slide-in">
      <div className="mb-2 flex items-center gap-2 font-mono text-[9.5px] text-muted-foreground/40 uppercase tracking-[0.18em]">
        <span className="inline-flex items-center gap-1">
          <span
            className="size-1 rounded-full"
            style={{ background: "var(--ok)" }}
          />
          agent
        </span>
        <span className="text-muted-foreground/25">/</span>
        <span className="text-muted-foreground/50">rekn</span>
      </div>
      <div className="space-y-3 text-foreground/95">
        {message.parts.map((part, idx) => (
          <PartRenderer
            isStreaming={isStreaming}
            isUser={false}
            key={`${message.id}-${part.type}-${idx.toString()}`}
            onSelectAgent={onSelectAgent}
            parentSessionId={parentSessionId}
            part={part}
            toolResultsById={toolResultsById}
          />
        ))}
      </div>
    </div>
  );
}

function PartRenderer({
  part,
  isUser,
  isStreaming,
  parentSessionId,
  onSelectAgent,
  toolResultsById,
}: {
  part: MessagePart;
  isUser: boolean;
  isStreaming: boolean;
  parentSessionId: string;
  onSelectAgent?: (agentId: string) => void;
  toolResultsById?: Map<string, Record<string, unknown>>;
}) {
  if (part.type === "text") {
    const text = (part as { content: string }).content;
    if (isUser) {
      return <p className="whitespace-pre-wrap">{text}</p>;
    }
    return (
      <ChatProse
        isAnimating={isStreaming}
        parseIncompleteMarkdown={isStreaming}
      >
        {text}
      </ChatProse>
    );
  }

  if (part.type === "tool-call") {
    const renderedPart = applyToolResultFallback(part, toolResultsById);
    return (
      <ToolCall
        onSelectAgent={onSelectAgent}
        parentSessionId={parentSessionId}
        part={renderedPart as never}
      />
    );
  }

  return null;
}

function applyToolResultFallback(
  part: MessagePart,
  toolResultsById: Map<string, Record<string, unknown>> | undefined
): ToolCallRenderablePart {
  const toolPart = part as ToolCallRenderablePart;
  if (toolPart.output !== undefined || !toolPart.id) {
    return toolPart;
  }
  const output = toolResultsById?.get(toolPart.id);
  return output === undefined ? toolPart : { ...toolPart, output };
}

function buildToolResultsById(
  parts: MessagePart[]
): Map<string, Record<string, unknown>> {
  const results = new Map<string, Record<string, unknown>>();
  for (const part of parts) {
    if (isToolResultPart(part)) {
      results.set(part.toolCallId, toolResultOutput(part));
    }
  }
  return results;
}

function isToolResultPart(part: MessagePart): part is ToolResultRenderablePart {
  return (
    part.type === "tool-result" &&
    typeof part.toolCallId === "string" &&
    typeof part.content === "string"
  );
}

function toolResultOutput(
  part: ToolResultRenderablePart
): Record<string, unknown> {
  if (part.state === "error") {
    return { error: part.error ?? parseToolResultContent(part.content) };
  }
  return toOutputRecord(parseToolResultContent(part.content));
}

function parseToolResultContent(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch {
    return content;
  }
}

function toOutputRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return { result: value };
}

function gatherText(parts: MessagePart[]): string {
  return parts
    .filter((p) => p.type === "text")
    .map((p) => (p as { content: string }).content)
    .join("\n")
    .trim();
}

function findSubagentResultPart(
  parts: { type: string }[]
): SubagentResultPart | null {
  const match = parts.find((p) => p.type === SUBAGENT_RESULT_PART_TYPE);
  if (!match) {
    return null;
  }
  const parsed = SubagentResultPartSchema.safeParse(match);
  return parsed.success ? parsed.data : null;
}

function CopyInlineAction({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
      timerRef.current = setTimeout(() => setCopied(false), 1400);
    } catch {
      /* noop */
    }
  }

  return (
    <button
      className="flex items-center gap-1 opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100"
      onClick={handleCopy}
      type="button"
    >
      {copied ? (
        <>
          <Check className="size-2.5" />
          <span>copied</span>
        </>
      ) : (
        <>
          <Copy className="size-2.5" />
          <span>copy</span>
        </>
      )}
    </button>
  );
}

function SubagentResultCard({
  agentId,
  task,
  result,
  onSelectAgent,
}: {
  agentId: string;
  task: string;
  result: string;
  onSelectAgent?: (agentId: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const firstLine = result.split("\n").find((l) => l.trim().length > 0) ?? "";
  const preview =
    firstLine.length > 140 ? `${firstLine.slice(0, 140)}…` : firstLine;

  return (
    <div className="w-full animate-slide-in">
      <div
        className={cn(
          "relative overflow-hidden rounded-md border bg-surface-1/60 transition-colors",
          expanded
            ? "border-border/70"
            : "border-border/40 hover:border-border/60"
        )}
      >
        <span
          aria-hidden="true"
          className="absolute inset-y-0 left-0 w-[2px]"
          style={{ background: "var(--ok)" }}
        />

        <div
          className={cn(
            "flex items-center gap-2.5 py-2 pr-2 pl-3",
            !expanded && "cursor-pointer hover:bg-muted/10"
          )}
          onClick={() => setExpanded((v) => !v)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setExpanded((v) => !v);
            }
          }}
          role="button"
          tabIndex={0}
        >
          <span
            aria-hidden="true"
            className="inline-flex size-3 shrink-0 items-center justify-center text-[10px] leading-none"
            style={{ color: "var(--ok)" }}
          >
            ↵
          </span>
          <span className="shrink-0 font-mono text-[10px] text-muted-foreground/55 uppercase tracking-[0.18em]">
            subagent
          </span>
          <span className="min-w-0 flex-1 truncate font-sans text-[12.5px] text-foreground/85">
            {task}
          </span>
          <button
            className="shrink-0 font-mono text-[10px] text-muted-foreground/45 tabular-nums transition-colors hover:text-foreground"
            onClick={(e) => {
              e.stopPropagation();
              onSelectAgent?.(agentId);
            }}
            title="Open subagent"
            type="button"
          >
            {agentId.slice(-8)}
          </button>
          <span
            className={cn(
              "shrink-0 text-[9px] text-muted-foreground/35 uppercase tracking-[0.18em] transition-transform",
              expanded && "rotate-90"
            )}
          >
            ▸
          </span>
        </div>

        {expanded ? (
          <div className="scrollbar-thin max-h-[420px] overflow-y-auto border-border/30 border-t px-3 py-2.5">
            <ChatProse>{result}</ChatProse>
          </div>
        ) : (
          <div className="px-3 pb-2">
            <p className="truncate text-[12px] text-muted-foreground/70">
              {preview}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
