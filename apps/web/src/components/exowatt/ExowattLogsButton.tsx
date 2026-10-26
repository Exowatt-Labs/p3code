import { ScrollTextIcon } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";

import { SidebarMenuButton, SidebarMenuItem, useSidebar } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  EXOWATT_LOGS_DIAGNOSTICS_ROUTE,
  openExowattLogs,
  resolveExowattLogsLabel,
} from "./exowattLogs";

export function useExowattOpenLogs() {
  const navigate = useNavigate();
  const label = resolveExowattLogsLabel(window.desktopBridge);
  const openLogs = () =>
    openExowattLogs({
      bridge: window.desktopBridge,
      openDiagnostics: () => navigate({ to: EXOWATT_LOGS_DIAGNOSTICS_ROUTE }),
    });
  return { label, openLogs };
}

// Mirrors upstream's SidebarUtilityItem (Settings / Pull Requests / Usage) so
// the footer keeps one density; the label lives in the tooltip and the button
// collapses to its icon with the rest of the row.
export function ExowattLogsButton() {
  const { isMobile, setOpenMobile } = useSidebar();
  const { label, openLogs } = useExowattOpenLogs();
  const handleClick = () => {
    if (isMobile) setOpenMobile(false);
    void openLogs();
  };

  return (
    <SidebarMenuItem className="shrink-0">
      <Tooltip>
        <TooltipTrigger
          render={
            <SidebarMenuButton aria-label="Logs" onClick={handleClick} size="icon">
              <ScrollTextIcon />
            </SidebarMenuButton>
          }
        />
        <TooltipPopup side="top">{label}</TooltipPopup>
      </Tooltip>
    </SidebarMenuItem>
  );
}
