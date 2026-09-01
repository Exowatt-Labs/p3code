import type { ExowattSidebarThreadSortMode } from "@t3tools/contracts/settings";
import {
  ArrowDownAZIcon,
  ArrowUpDownIcon,
  CalendarDaysIcon,
  CircleDotIcon,
  Clock3Icon,
  FoldersIcon,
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

export function ExowattSidebarThreadSortControl({
  mode,
  groupByProject,
  onModeChange,
  onGroupByProjectChange,
}: {
  readonly mode: ExowattSidebarThreadSortMode;
  readonly groupByProject: boolean;
  readonly onModeChange: (mode: ExowattSidebarThreadSortMode) => void;
  readonly onGroupByProjectChange: (enabled: boolean) => void;
}) {
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              aria-label="Sort and group threads"
              className="relative inline-flex size-8 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-sidebar-ring"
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
        >
          <span className="flex items-center gap-2">
            <FoldersIcon className="size-4 text-muted-foreground" />
            <span>Group by project/workspace</span>
          </span>
        </MenuCheckboxItem>
      </MenuPopup>
    </Menu>
  );
}
