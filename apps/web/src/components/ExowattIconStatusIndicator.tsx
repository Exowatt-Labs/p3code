import type { RuntimeSubagentStatus } from "@t3tools/client-runtime/state/subagentRuntime";
import type { OrchestrationLatestTurnState } from "@t3tools/contracts";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import type { SidebarThreadStatus } from "./Sidebar.logic";

export type ExowattStatusLightState = "running" | "completed" | "failed" | "cancelled" | "idle";

export interface ExowattStatusLightPresentation {
  readonly dotClass: string;
  readonly label: string;
  readonly pulse: boolean;
}

export const EXOWATT_STATUS_LIGHTS: Record<
  ExowattStatusLightState,
  ExowattStatusLightPresentation
> = {
  running: { dotClass: "bg-blue-500", label: "Running", pulse: true },
  completed: { dotClass: "bg-emerald-500", label: "Completed", pulse: false },
  failed: { dotClass: "bg-red-500", label: "Failed", pulse: false },
  cancelled: { dotClass: "bg-amber-500", label: "Cancelled", pulse: false },
  idle: { dotClass: "bg-muted-foreground/50", label: "Idle", pulse: false },
};

export const EXOWATT_SUBAGENT_STATUS_LABELS: Record<RuntimeSubagentStatus, string> = {
  pending: "Pending",
  running: "Running",
  waiting: "Waiting · needs input",
  idle: "Idle · resumable",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
  interrupted: "Interrupted",
};

export function resolveExowattSubagentStatus(
  status: RuntimeSubagentStatus,
): ExowattStatusLightState {
  switch (status) {
    case "running":
      return "running";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
    case "interrupted":
      return "cancelled";
    case "pending":
    case "waiting":
    case "idle":
      return "idle";
  }
}

export function resolveExowattThreadStatus(input: {
  readonly sidebarStatus: SidebarThreadStatus;
  readonly latestTurnState: OrchestrationLatestTurnState | null;
}): ExowattStatusLightState {
  if (input.sidebarStatus === "working") {
    return "running";
  }
  if (input.sidebarStatus === "failed" || input.latestTurnState === "error") {
    return "failed";
  }
  if (input.latestTurnState === "completed") {
    return "completed";
  }
  return "idle";
}

export function ExowattStatusLight({
  status,
  label,
  compact = false,
}: {
  readonly status: ExowattStatusLightState;
  readonly label?: string | undefined;
  readonly compact?: boolean;
}) {
  const presentation = EXOWATT_STATUS_LIGHTS[status];
  return (
    <span
      role="img"
      aria-label={`Status: ${label ?? presentation.label}`}
      data-status-light={status}
      className={cn(
        "block shrink-0 rounded-full ring-2 ring-background shadow-sm",
        compact ? "size-2" : "size-2.5",
        presentation.dotClass,
        presentation.pulse && "animate-status-pulse motion-reduce:animate-none",
      )}
    />
  );
}

export function ExowattIconStatusIndicator({
  status,
  label,
  compact = false,
  className,
  children,
}: {
  readonly status: ExowattStatusLightState;
  readonly label?: string | undefined;
  readonly compact?: boolean;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <span
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center",
        compact ? "size-4" : "size-5",
        className,
      )}
    >
      {children}
      <span className={cn("absolute", compact ? "-bottom-0.5 -right-0.5" : "-bottom-1 -right-1")}>
        <ExowattStatusLight status={status} label={label} compact={compact} />
      </span>
    </span>
  );
}
