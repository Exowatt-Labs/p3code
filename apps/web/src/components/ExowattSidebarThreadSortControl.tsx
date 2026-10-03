import type {
  ExowattSidebarProjectSort,
  ExowattSidebarThreadSortMode,
} from "@t3tools/contracts/settings";
import {
  ArrowDownAZIcon,
  ArrowUpDownIcon,
  CalendarDaysIcon,
  CircleDotIcon,
  Clock3Icon,
  FoldersIcon,
  HandIcon,
} from "lucide-react";
import type { ComponentType } from "react";

import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "./ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

export const EXOWATT_SIDEBAR_THREAD_SORT_OPTIONS: readonly {
  readonly value: ExowattSidebarThreadSortMode;
  readonly label: string;
  readonly icon: ComponentType<{ className?: string }>;
}[] = [
  { value: "activity", label: "Last activity", icon: Clock3Icon },
  { value: "created_at", label: "Created date", icon: CalendarDaysIcon },
  { value: "name", label: "Name", icon: ArrowDownAZIcon },
  { value: "status", label: "Status", icon: CircleDotIcon },
];
const SORT_OPTIONS = EXOWATT_SIDEBAR_THREAD_SORT_OPTIONS;

/** Section order for the grouped default sidebar (PR #23's project sort set). */
export const EXOWATT_SIDEBAR_PROJECT_SORT_OPTIONS: readonly {
  readonly value: ExowattSidebarProjectSort;
  readonly label: string;
  readonly icon: ComponentType<{ className?: string }>;
}[] = [
  { value: "activity", label: "Last activity", icon: Clock3Icon },
  { value: "created_at", label: "Created date", icon: CalendarDaysIcon },
  { value: "name", label: "Name", icon: ArrowDownAZIcon },
  { value: "manual", label: "Manual", icon: HandIcon },
];

export function ExowattSidebarThreadSortControl({
  mode,
  groupByProject,
  projectSort,
  onModeChange,
  onGroupByProjectChange,
  onProjectSortChange,
}: {
  readonly mode: ExowattSidebarThreadSortMode;
  readonly groupByProject: boolean;
  readonly projectSort?: ExowattSidebarProjectSort | undefined;
  readonly onModeChange: (mode: ExowattSidebarThreadSortMode) => void;
  readonly onGroupByProjectChange: (enabled: boolean) => void;
  readonly onProjectSortChange?: ((sort: ExowattSidebarProjectSort) => void) | undefined;
}) {
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <button
                  type="button"
                  aria-label="Sort and group threads"
                  className="relative inline-flex size-8 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                />
              }
            />
          }
        >
          <ArrowUpDownIcon className="size-4" />
        </TooltipTrigger>
        <TooltipPopup side="right">Sort and group threads</TooltipPopup>
      </Tooltip>
      <MenuPopup align="end" side="bottom" className="min-w-52">
        <MenuGroup>
          <MenuGroupLabel>Sort threads</MenuGroupLabel>
          <MenuRadioGroup
            value={mode}
            onValueChange={(value) => onModeChange(value as ExowattSidebarThreadSortMode)}
          >
            {SORT_OPTIONS.map((option) => {
              const Icon = option.icon;
              return (
                <MenuRadioItem key={option.value} value={option.value}>
                  <span className="flex items-center gap-2">
                    <Icon className="size-4 text-muted-foreground" />
                    <span>{option.label}</span>
                  </span>
                </MenuRadioItem>
              );
            })}
          </MenuRadioGroup>
        </MenuGroup>
        <MenuSeparator />
        <MenuCheckboxItem
          checked={groupByProject}
          onCheckedChange={onGroupByProjectChange}
          variant="switch"
          data-testid="exowatt-sidebar-group-by-project"
        >
          <span className="flex items-center gap-2">
            <FoldersIcon className="size-4 text-muted-foreground" />
            <span>Group by project</span>
          </span>
        </MenuCheckboxItem>
        {groupByProject && projectSort !== undefined && onProjectSortChange ? (
          <>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>Sort projects</MenuGroupLabel>
              <MenuRadioGroup
                value={projectSort}
                onValueChange={(value) => onProjectSortChange(value as ExowattSidebarProjectSort)}
              >
                {EXOWATT_SIDEBAR_PROJECT_SORT_OPTIONS.map((option) => {
                  const Icon = option.icon;
                  return (
                    <MenuRadioItem key={option.value} value={option.value}>
                      <span className="flex items-center gap-2">
                        <Icon className="size-4 text-muted-foreground" />
                        <span>{option.label}</span>
                      </span>
                    </MenuRadioItem>
                  );
                })}
              </MenuRadioGroup>
            </MenuGroup>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
