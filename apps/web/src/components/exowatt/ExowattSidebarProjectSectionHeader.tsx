import { ChevronDownIcon } from "lucide-react";

import { cn } from "~/lib/utils";

/**
 * Collapsible header for one project section of the grouped default sidebar.
 * Styled after upstream's Snoozed / Settled shelf headers so the stream reads
 * as one hierarchy: project → (pinned, active, snoozed, settled).
 */
export function ExowattSidebarProjectSectionHeader({
  projectKey,
  title,
  threadCount,
  collapsed,
  onToggle,
}: {
  readonly projectKey: string;
  readonly title: string;
  readonly threadCount: number;
  readonly collapsed: boolean;
  readonly onToggle: (projectKey: string) => void;
}) {
  return (
    <li data-thread-selection-safe className="list-none" data-exowatt-sidebar-project-section="">
      <button
        type="button"
        onClick={() => onToggle(projectKey)}
        aria-expanded={!collapsed}
        data-testid="exowatt-sidebar-project-section-toggle"
        className="mb-0.5 mt-2 flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-left hover:bg-sidebar-row-hover"
      >
        <span className="min-w-0 truncate text-xs font-semibold text-sidebar-foreground/85">
          {title}
        </span>
        <span className="shrink-0 text-[11px] tabular-nums text-sidebar-muted-foreground/60">
          {threadCount}
        </span>
        <span className="h-px flex-1 bg-sidebar-border/60" />
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-sidebar-muted-foreground/70 transition-transform",
            collapsed && "-rotate-90",
          )}
        />
      </button>
    </li>
  );
}
