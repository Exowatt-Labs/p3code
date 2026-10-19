import { ChevronDownIcon, GripVerticalIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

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
  onMove,
}: {
  readonly projectKey: string;
  readonly title: string;
  readonly threadCount: number;
  readonly collapsed: boolean;
  readonly onToggle: (projectKey: string) => void;
  /** Available for real projects while grouped manual sorting is selected. */
  readonly onMove?: ((sourceKey: string, targetKey: string) => void) | undefined;
}) {
  return (
    <li
      data-thread-selection-safe
      className="list-none"
      data-exowatt-sidebar-project-section=""
      onDragOver={
        onMove
          ? (event) => {
              if (event.dataTransfer.types.includes("application/x-p3-project-section"))
                event.preventDefault();
            }
          : undefined
      }
      onDrop={
        onMove
          ? (event) => {
              const sourceKey = event.dataTransfer.getData("application/x-p3-project-section");
              if (sourceKey && sourceKey !== projectKey) {
                event.preventDefault();
                onMove(sourceKey, projectKey);
              }
            }
          : undefined
      }
    >
      <div className="flex items-center">
        {onMove ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  draggable
                  onDragStart={(event) => {
                    event.dataTransfer.setData("application/x-p3-project-section", projectKey);
                    event.dataTransfer.effectAllowed = "move";
                  }}
                  aria-label={`Drag ${title} to reorder projects`}
                  className="mt-2 flex h-7 cursor-grab items-center pl-1 text-sidebar-muted-foreground"
                />
              }
            >
              <GripVerticalIcon aria-hidden className="size-3.5" />
            </TooltipTrigger>
            <TooltipPopup side="top">Drag to reorder projects</TooltipPopup>
          </Tooltip>
        ) : null}
        <button
          type="button"
          onClick={() => onToggle(projectKey)}
          aria-expanded={!collapsed}
          data-testid="exowatt-sidebar-project-section-toggle"
          className="mb-0.5 mt-2 flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-left hover:bg-sidebar-row-hover"
        >
          <span className="min-w-0 truncate text-xs font-semibold text-sidebar-foreground/85">
            {title}
          </span>
          <span className="shrink-0 text-2xs tabular-nums text-sidebar-muted-foreground/60">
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
      </div>
    </li>
  );
}
