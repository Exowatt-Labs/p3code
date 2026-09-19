import type { ExowattSidebarFilterWindow } from "@t3tools/contracts/settings";
import { BellRingIcon, ArchiveXIcon, FilterIcon, MonitorSmartphoneIcon } from "lucide-react";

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
  MenuTrigger,
} from "./ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

/**
 * Sibling of `ExowattSidebarThreadSortControl`: same trigger size, tooltip and
 * menu primitives, one step to its right in the sidebar header. Shows a dot
 * when any filter is away from its default.
 */
export function ExowattSidebarThreadFilterControl({
  filter,
  onFilterChange,
  onReset,
}: {
  readonly filter: ExowattSidebarFilterState;
  readonly onFilterChange: (patch: Partial<ExowattSidebarFilterState>) => void;
  readonly onReset: () => void;
}) {
  const activeCount = countActiveExowattSidebarFilters(filter);
  const isActive = activeCount > 0;
  const label = isActive ? `Filter threads (${activeCount} active)` : "Filter threads";

  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              aria-label={label}
              data-testid="exowatt-sidebar-filter-trigger"
              data-filtered={isActive ? "" : undefined}
              className="relative inline-flex size-8 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-sidebar-ring data-filtered:text-primary"
            />
          }
        >
          <FilterIcon className="size-4" />
          {isActive ? (
            <span
              aria-hidden="true"
              className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-primary"
            />
          ) : null}
        </TooltipTrigger>
        <TooltipPopup side="right">{label}</TooltipPopup>
      </Tooltip>
      <MenuPopup align="end" side="bottom" className="min-w-52">
        <MenuGroup>
          <MenuGroupLabel>Active within</MenuGroupLabel>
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
        </MenuGroup>
        <MenuSeparator />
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
        <MenuSeparator />
        <MenuItem disabled={!isActive} onClick={onReset} data-testid="exowatt-sidebar-filter-reset">
          Reset filters
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
