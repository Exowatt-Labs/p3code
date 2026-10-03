/**
 * Exowatt: a small status light overlaid on an icon (feads Agentwatch lanes).
 */
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

export type ExowattStatusLightState = "running" | "completed" | "failed" | "cancelled" | "idle";

export interface ExowattStatusLightPresentation {
  readonly dotClass: string;
  readonly label: string;
  readonly pulse: boolean;
}

const EXOWATT_STATUS_LIGHTS: Record<ExowattStatusLightState, ExowattStatusLightPresentation> = {
  running: { dotClass: "bg-blue-500", label: "Running", pulse: true },
  completed: { dotClass: "bg-emerald-500", label: "Completed", pulse: false },
  failed: { dotClass: "bg-red-500", label: "Failed", pulse: false },
  cancelled: { dotClass: "bg-amber-500", label: "Cancelled", pulse: false },
  idle: { dotClass: "bg-muted-foreground/50", label: "Idle", pulse: false },
};

function ExowattStatusLight({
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
