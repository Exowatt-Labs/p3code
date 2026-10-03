import { BotIcon, Grid2x2PlusIcon } from "lucide-react";
import { useLocation, useRouter } from "@tanstack/react-router";

import { useSidebar } from "../ui/sidebar";
import { ExowattSidebarNavGroup } from "./ExowattSidebarNavGroup";

type ExowattProductRoute = "/agents" | "/customize";

/**
 * Exowatt: the P3 product pages above upstream's thread header. Agents holds
 * the feads Agentwatch and My Board panels; Customize holds the harness MCP,
 * connectors, appearance and pets pages.
 */
export function ExowattSidebarTopNav() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebar();

  const navigateTo = (to: ExowattProductRoute) => {
    if (isMobile) setOpenMobile(false);
    void router.navigate({ to });
  };

  return (
    <ExowattSidebarNavGroup
      entries={[
        {
          id: "agents",
          label: "Agents",
          icon: BotIcon,
          isActive: pathname === "/agents",
          onSelect: () => navigateTo("/agents"),
        },
        {
          id: "customize",
          label: "Customize",
          icon: Grid2x2PlusIcon,
          isActive: pathname === "/customize" || pathname.startsWith("/customize/"),
          onSelect: () => navigateTo("/customize"),
        },
      ]}
    />
  );
}
