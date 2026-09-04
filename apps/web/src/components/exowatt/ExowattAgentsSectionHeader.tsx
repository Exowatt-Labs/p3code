import { ChevronDownIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import type { ExowattAgentsSectionId } from "./useExowattAgentsSections";

/**
 * Collapsible header for one stacked section of /agents (Agentwatch, My board,
 * P3 agents). Same quiet rule as the sidebar's project headers: a word, a
 * hairline, a chevron; anything numeric sits in `aside` as plain text.
 */
export function ExowattAgentsSectionHeader({
  id,
  title,
  source,
  aside,
  collapsed,
  onToggle,
  className,
}: {
  readonly id: ExowattAgentsSectionId;
  readonly title: string;
  /** Where the data comes from ("feads"); omitted for P3's own list. */
  readonly source?: string;
  readonly aside?: ReactNode;
  readonly collapsed: boolean;
  readonly onToggle: (id: ExowattAgentsSectionId) => void;
  readonly className?: string;
}) {
  return (
    <button
      type="button"
      onClick={() => onToggle(id)}
      aria-expanded={!collapsed}
      aria-controls={`exowatt-agents-section-${id}`}
      data-testid={`exowatt-agents-section-toggle-${id}`}
      className={cn(
        "flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:outline-none",
        className,
      )}
    >
      <ChevronDownIcon
        aria-hidden
        className={cn(
          "size-3.5 shrink-0 text-muted-foreground/70 transition-transform",
          collapsed && "-rotate-90",
        )}
      />
      <span className="min-w-0 truncate text-xs font-semibold text-foreground/85">{title}</span>
      {source ? (
        <span className="shrink-0 text-[11px] text-muted-foreground/70">{source}</span>
      ) : null}
      <span className="h-px flex-1 bg-border/60" />
      {aside ? (
        <span className="shrink-0 truncate text-[11px] tabular-nums text-muted-foreground">
          {aside}
        </span>
      ) : null}
    </button>
  );
}
