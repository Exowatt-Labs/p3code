import { useNavigate } from "@tanstack/react-router";
import { SparklesIcon } from "lucide-react";
import { useCallback } from "react";

import { SidebarMenuButton, SidebarMenuItem, useSidebar } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export const EXOWATT_CHANGELOG_ROUTE = "/changelog" as const;
export const EXOWATT_CHANGELOG_LABEL = "What's new";

// Mirrors upstream's SidebarUtilityItem (Settings / Usage) so the footer keeps
// one density; the label lives in the tooltip and the button collapses to its
// icon with the rest of the row.
export function ExowattChangelogButton() {
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const handleClick = useCallback(() => {
    if (isMobile) setOpenMobile(false);
    void navigate({ to: EXOWATT_CHANGELOG_ROUTE });
  }, [isMobile, navigate, setOpenMobile]);

  return (
    <SidebarMenuItem className="shrink-0">
      <Tooltip>
        <TooltipTrigger
          render={
            <SidebarMenuButton
              aria-label={EXOWATT_CHANGELOG_LABEL}
              onClick={handleClick}
              size="icon"
            >
              <SparklesIcon />
            </SidebarMenuButton>
          }
        />
        <TooltipPopup side="top">{EXOWATT_CHANGELOG_LABEL}</TooltipPopup>
      </Tooltip>
    </SidebarMenuItem>
  );
}
