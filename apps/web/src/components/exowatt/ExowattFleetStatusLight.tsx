/**
 * Status light for the Agents fleet page. Same states, colours, and prop
 * shape as the shared `ExowattStatusLight` in
 * `~/components/ExowattIconStatusIndicator` (feads forca-5v3); once that
 * lands on exowatt/main this file becomes a re-export.
 */
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import type { ExowattFleetStatus } from "~/state/exowattAgentFleet.logic";

export type ExowattStatusLightState = "running" | "completed" | "failed" | "cancelled" | "idle";

const LIGHTS: Record<
  ExowattStatusLightState,
  { readonly dotClass: string; readonly label: string; readonly pulse: boolean }
> = {
  running: { dotClass: "bg-blue-500", label: "Running", pulse: true },
  completed: { dotClass: "bg-emerald-500", label: "Completed", pulse: false },
  failed: { dotClass: "bg-red-500", label: "Failed", pulse: false },
  cancelled: { dotClass: "bg-amber-500", label: "Cancelled", pulse: false },
  idle: { dotClass: "bg-muted-foreground/50", label: "Idle", pulse: false },
};

export function fleetStatusToLight(status: ExowattFleetStatus): ExowattStatusLightState {
  switch (status) {
    case "running":
      return "running";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    case "waiting":
    case "idle":
      return "idle";
  }
}

export function ExowattFleetStatusLight({
  status,
  label,
  compact = false,
}: {
  readonly status: ExowattStatusLightState;
  readonly label?: string | undefined;
  readonly compact?: boolean;
}) {
  const light = LIGHTS[status];
  return (
    <span
      role="img"
      aria-label={`Status: ${label ?? light.label}`}
      data-status-light={status}
      className={cn(
        "block rounded-full ring-2 ring-background shadow-sm",
        compact ? "size-2" : "size-2.5",
        light.dotClass,
        light.pulse && "animate-status-pulse motion-reduce:animate-none",
      )}
    />
  );
}

/** Icon with the light pinned to its bottom-right corner. */
export function ExowattFleetIconStatus({
  status,
  label,
  className,
  children,
}: {
  readonly status: ExowattStatusLightState;
  readonly label?: string | undefined;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <span
      className={cn("relative inline-flex size-5 shrink-0 items-center justify-center", className)}
    >
      {children}
      <span className="absolute -right-1 -bottom-1">
        <ExowattFleetStatusLight status={status} label={label} />
      </span>
    </span>
  );
}
