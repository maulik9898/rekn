import type { CSSProperties } from "react";

import { cn } from "@/lib/utils";

export type AgentProgressSize = "xs" | "sm" | "md" | "lg";

const SIZE_MAP: Record<AgentProgressSize, number> = {
  xs: 8,
  sm: 10,
  md: 12,
  lg: 14,
};

/**
 * Rotating ring used wherever an agent/session/tool is in a running state.
 * Thin conic-gradient arc sweeps from transparent → accent; matches the
 * terminal-instrument feel of the rest of the app without the busy pulse
 * of a filled dot.
 */
export function AgentProgress({
  className,
  color,
  size = "md",
  style,
  title,
}: {
  className?: string;
  color?: string;
  size?: AgentProgressSize | number;
  style?: CSSProperties;
  title?: string;
}) {
  const resolvedSize = typeof size === "number" ? size : SIZE_MAP[size];
  const merged: CSSProperties = {
    width: resolvedSize,
    height: resolvedSize,
    ...(color ? { ["--rekn-ring-color" as string]: color } : {}),
    ...style,
  };
  if (title) {
    return (
      <span
        aria-label={title}
        className={cn("rekn-ring shrink-0", className)}
        role="status"
        style={merged}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={cn("rekn-ring shrink-0", className)}
      style={merged}
    />
  );
}
