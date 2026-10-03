import type {
  ExowattSidebarThreadFilter,
  ExowattSidebarThreadSortMode,
  SidebarProjectSortOrder,
} from "@t3tools/contracts/settings";
import {
  BellRingIcon,
  CircleDotIcon,
  LayersIcon,
  ListFilterIcon,
  PinIcon,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { useClientSettings, useUpdateClientSettings } from "~/hooks/useSettings";
import { EXOWATT_SIDEBAR_THREAD_SORT_OPTIONS } from "../ExowattSidebarThreadSortControl";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export const EXOWATT_SIDEBAR_THREAD_FILTER_OPTIONS: readonly {
  readonly value: ExowattSidebarThreadFilter;
  readonly label: string;
  readonly icon: LucideIcon;
}[] = [
  { value: "all", label: "All threads", icon: LayersIcon },
  { value: "running", label: "Running", icon: CircleDotIcon },
  { value: "needs-attention", label: "Needs attention", icon: BellRingIcon },
  { value: "pinned", label: "Pinned", icon: PinIcon },
];

/**
 * Cursor-style section-header control: one trigger for thread sort (the PR #23
 * modes), the thread filter and the upstream project ordering / visible-count
 * options the caller passes through.
 */
export function ExowattSidebarSortFilterMenu({
  projectSortOptions,
  projectSortOrder,
  onProjectSortOrderChange,
  visibleThreadsControl,
  triggerClassName,
}: {
  readonly projectSortOptions: ReadonlyArray<{
    readonly value: SidebarProjectSortOrder;
    readonly label: string;
  }>;
  readonly projectSortOrder: SidebarProjectSortOrder;
  readonly onProjectSortOrderChange: (sortOrder: SidebarProjectSortOrder) => void;
  /** Upstream's "Visible threads" number field, rendered under its own label. */
  readonly visibleThreadsControl?: ReactNode;
  readonly triggerClassName?: string;
}) {
  const sortMode = useClientSettings((settings) => settings["exowatt.sidebarSort"]);
  const filter = useClientSettings((settings) => settings.exowattSidebarThreadFilter);
  const updateSettings = useUpdateClientSettings();
  const isFiltered = filter !== "all";

  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <button
                  type="button"
                  aria-label="Sort and filter threads"
                  data-exowatt-sidebar-sort-filter=""
                  data-filtered={isFiltered ? "" : undefined}
                  className={
                    triggerClassName ??
                    "inline-flex h-6 min-w-6 cursor-pointer items-center justify-center rounded-md px-0.5 text-icon-muted transition-colors hover:bg-accent hover:text-foreground data-filtered:text-primary"
                  }
                />
              }
            />
          }
        >
          <ListFilterIcon className="size-3.5" />
        </TooltipTrigger>
        <TooltipPopup side="right">
          {isFiltered ? "Sort and filter threads (filter active)" : "Sort and filter threads"}
        </TooltipPopup>
      </Tooltip>
      <MenuPopup align="end" side="bottom" className="min-w-52">
        <MenuGroup>
          <MenuGroupLabel>Sort threads</MenuGroupLabel>
          <MenuRadioGroup
            value={sortMode}
            onValueChange={(value) =>
              updateSettings({
                "exowatt.sidebarSort": value as ExowattSidebarThreadSortMode,
              })
            }
          >
            {EXOWATT_SIDEBAR_THREAD_SORT_OPTIONS.map((option) => {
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
        <MenuGroup>
          <MenuGroupLabel>Filter</MenuGroupLabel>
          <MenuRadioGroup
            value={filter}
            onValueChange={(value) =>
              updateSettings({ exowattSidebarThreadFilter: value as ExowattSidebarThreadFilter })
            }
          >
            {EXOWATT_SIDEBAR_THREAD_FILTER_OPTIONS.map((option) => {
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
        <MenuGroup>
          <MenuGroupLabel>Sort projects</MenuGroupLabel>
          <MenuRadioGroup
            value={projectSortOrder}
            onValueChange={(value) => onProjectSortOrderChange(value as SidebarProjectSortOrder)}
          >
            {projectSortOptions.map((option) => (
              <MenuRadioItem key={option.value} value={option.value}>
                {option.label}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
        {visibleThreadsControl ? (
          <>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>Visible threads</MenuGroupLabel>
              <div className="px-2 py-1">{visibleThreadsControl}</div>
            </MenuGroup>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
