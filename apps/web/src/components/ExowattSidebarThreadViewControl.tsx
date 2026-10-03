import type {
  ExowattSidebarFilterWindow,
  ExowattSidebarProjectSort,
  ExowattSidebarThreadSortMode,
} from "@t3tools/contracts/settings";
import {
  ArchiveXIcon,
  BellRingIcon,
  Clock3Icon,
  FolderIcon,
  FoldersIcon,
  MonitorSmartphoneIcon,
  SlidersHorizontalIcon,
} from "lucide-react";

import {
  EXOWATT_SIDEBAR_PROJECT_SORT_OPTIONS,
  EXOWATT_SIDEBAR_THREAD_SORT_OPTIONS,
} from "./ExowattSidebarThreadSortControl";
import { ProjectFavicon, type ProjectFaviconProject } from "./ProjectFavicon";
import {
  EXOWATT_SIDEBAR_FILTER_WINDOW_OPTIONS,
  countActiveExowattSidebarFilters,
  type ExowattSidebarFilterState,
} from "./Sidebar.filter";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "./ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

/** What the Project submenu needs from a sidebar project group. */
export type ExowattSidebarViewProject = ProjectFaviconProject & {
  readonly projectKey: string;
  readonly displayName: string;
};

const ALL_PROJECTS_VALUE = "all";

/**
 * One sidebar-header control for everything that shapes the thread list:
 * which project is in scope, how threads (and grouped projects) sort, and the
 * activity / device / needs-me / settled filters. Replaces the separate
 * project-scope icon, sort menu and filter menu that used to sit side by side.
 * Shows a dot when a project is scoped or any filter is away from its default.
 */
export function ExowattSidebarThreadViewControl<P extends ExowattSidebarViewProject>({
  projects,
  projectScopeKey,
  onProjectScopeChange,
  onOpenProjectSettings,
  mode,
  groupByProject,
  projectSort,
  onModeChange,
  onGroupByProjectChange,
  onProjectSortChange,
  filter,
  onFilterChange,
  onReset,
}: {
  readonly projects: readonly P[];
  /** `null` = all projects. */
  readonly projectScopeKey: string | null;
  readonly onProjectScopeChange: (projectKey: string | null) => void;
  /** Right-click on a project row opens its settings, as the old picker did. */
  readonly onOpenProjectSettings?: ((project: P) => void) | undefined;
  readonly mode: ExowattSidebarThreadSortMode;
  readonly groupByProject: boolean;
  readonly projectSort?: ExowattSidebarProjectSort | undefined;
  readonly onModeChange: (mode: ExowattSidebarThreadSortMode) => void;
  readonly onGroupByProjectChange: (enabled: boolean) => void;
  readonly onProjectSortChange?: ((sort: ExowattSidebarProjectSort) => void) | undefined;
  readonly filter: ExowattSidebarFilterState;
  readonly onFilterChange: (patch: Partial<ExowattSidebarFilterState>) => void;
  /** Clears every filter and the project scope. */
  readonly onReset: () => void;
}) {
  const scopedProject =
    projectScopeKey === null
      ? null
      : (projects.find((project) => project.projectKey === projectScopeKey) ?? null);
  const activeCount = countActiveExowattSidebarFilters(filter) + (scopedProject ? 1 : 0);
  const isActive = activeCount > 0;
  const label = isActive
    ? `Sort and filter threads (${activeCount} active)`
    : "Sort and filter threads";
  const windowLabel =
    EXOWATT_SIDEBAR_FILTER_WINDOW_OPTIONS.find((option) => option.value === filter.window)?.label ??
    "All time";
  const projectSortLabel =
    EXOWATT_SIDEBAR_PROJECT_SORT_OPTIONS.find((option) => option.value === projectSort)?.label ??
    "Last activity";

  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <button
                  type="button"
                  aria-label={label}
                  data-testid="exowatt-sidebar-view-trigger"
                  data-filtered={isActive ? "" : undefined}
                  className="relative inline-flex size-8 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring data-filtered:text-primary"
                />
              }
            />
          }
        >
          <SlidersHorizontalIcon className="size-4" />
          {isActive ? (
            <span
              aria-hidden="true"
              className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-primary"
            />
          ) : null}
        </TooltipTrigger>
        <TooltipPopup side="right">{label}</TooltipPopup>
      </Tooltip>
      <MenuPopup align="end" side="bottom" className="min-w-56">
        <MenuGroup>
          <MenuGroupLabel>Project</MenuGroupLabel>
          <MenuSub>
            <MenuSubTrigger data-testid="exowatt-sidebar-view-project">
              {scopedProject ? (
                // Wrapped so the trigger's svg color rule cannot override a
                // project's own icon color.
                <span className="flex shrink-0">
                  <ProjectFavicon project={scopedProject} className="size-4" />
                </span>
              ) : (
                <FolderIcon className="size-4" />
              )}
              <span className="min-w-0 flex-1 truncate">
                {scopedProject ? scopedProject.displayName : "All projects"}
              </span>
            </MenuSubTrigger>
            <MenuSubPopup className="max-h-[min(24rem,var(--available-height))] min-w-52 max-w-72 overflow-y-auto">
              <MenuRadioGroup
                value={projectScopeKey ?? ALL_PROJECTS_VALUE}
                onValueChange={(value) =>
                  onProjectScopeChange(value === ALL_PROJECTS_VALUE ? null : String(value))
                }
              >
                <MenuRadioItem value={ALL_PROJECTS_VALUE}>
                  <span className="flex min-w-0 items-center gap-2">
                    <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="truncate">All projects</span>
                  </span>
                </MenuRadioItem>
                {projects.map((project) => (
                  <MenuRadioItem
                    key={project.projectKey}
                    value={project.projectKey}
                    title={onOpenProjectSettings ? "Right-click for project settings" : undefined}
                    onContextMenu={(event) => {
                      if (!onOpenProjectSettings) return;
                      event.preventDefault();
                      event.stopPropagation();
                      onOpenProjectSettings(project);
                    }}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <ProjectFavicon project={project} className="size-4 shrink-0" />
                      <span className="truncate">{project.displayName}</span>
                    </span>
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuSubPopup>
          </MenuSub>
        </MenuGroup>
        <MenuSeparator />
        <MenuGroup>
          <MenuGroupLabel>Sort threads</MenuGroupLabel>
          <MenuRadioGroup
            value={mode}
            onValueChange={(value) => onModeChange(value as ExowattSidebarThreadSortMode)}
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
          <MenuSub>
            <MenuSubTrigger>
              <FoldersIcon className="size-4" />
              <span className="min-w-0 flex-1 truncate">Sort projects</span>
              <span className="text-xs text-muted-foreground">{projectSortLabel}</span>
            </MenuSubTrigger>
            <MenuSubPopup className="min-w-48">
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
            </MenuSubPopup>
          </MenuSub>
        ) : null}
        <MenuSeparator />
        <MenuGroup>
          <MenuGroupLabel>Filter</MenuGroupLabel>
          <MenuSub>
            <MenuSubTrigger data-testid="exowatt-sidebar-filter-window">
              <Clock3Icon className="size-4" />
              <span className="min-w-0 flex-1 truncate">Active within</span>
              <span className="text-xs text-muted-foreground">{windowLabel}</span>
            </MenuSubTrigger>
            <MenuSubPopup className="min-w-44">
              <MenuRadioGroup
                value={filter.window}
                onValueChange={(value) =>
                  onFilterChange({ window: value as ExowattSidebarFilterWindow })
                }
              >
                {EXOWATT_SIDEBAR_FILTER_WINDOW_OPTIONS.map((option) => (
                  <MenuRadioItem key={option.value} value={option.value}>
                    {option.label}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuSubPopup>
          </MenuSub>
          <MenuCheckboxItem
            checked={filter.thisDeviceOnly}
            onCheckedChange={(checked) => onFilterChange({ thisDeviceOnly: checked })}
            variant="switch"
            data-testid="exowatt-sidebar-filter-this-device"
          >
            <span className="flex items-center gap-2">
              <MonitorSmartphoneIcon className="size-4 text-muted-foreground" />
              <span>This device only</span>
            </span>
          </MenuCheckboxItem>
          <MenuCheckboxItem
            checked={filter.needsMeOnly}
            onCheckedChange={(checked) => onFilterChange({ needsMeOnly: checked })}
            variant="switch"
            data-testid="exowatt-sidebar-filter-needs-me"
          >
            <span className="flex items-center gap-2">
              <BellRingIcon className="size-4 text-muted-foreground" />
              <span>Needs me only</span>
            </span>
          </MenuCheckboxItem>
          <MenuCheckboxItem
            checked={filter.hideSettled}
            onCheckedChange={(checked) => onFilterChange({ hideSettled: checked })}
            variant="switch"
            data-testid="exowatt-sidebar-filter-hide-settled"
          >
            <span className="flex items-center gap-2">
              <ArchiveXIcon className="size-4 text-muted-foreground" />
              <span>Hide settled</span>
            </span>
          </MenuCheckboxItem>
        </MenuGroup>
        <MenuSeparator />
        <MenuItem disabled={!isActive} onClick={onReset} data-testid="exowatt-sidebar-filter-reset">
          Reset filters
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
