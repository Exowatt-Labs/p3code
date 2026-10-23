import { BotIcon, Grid2x2PlusIcon, RadarIcon } from "lucide-react";
import { useLocation, useRouter } from "@tanstack/react-router";

import { useClientSettings } from "../../hooks/useSettings";
import { useSidebar } from "../ui/sidebar";
import { type ExowattSidebarNavEntry, ExowattSidebarNavGroup } from "./ExowattSidebarNavGroup";

type ExowattProductRoute = "/orchestrator" | "/agents" | "/customize";

/**
 * Exowatt: the P3 product pages above upstream's thread header. Agents holds
 * the feads Agentwatch and My Board panels; Customize holds the harness MCP,
 * connectors, appearance and pets pages. The experimental Orchestrator tab
 * sits on top while `exowatt.orchestratorTab` is on.
 */
export function ExowattSidebarTopNav() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebar();
  const orchestratorTab = useClientSettings((settings) => settings["exowatt.orchestratorTab"]);

  const navigateTo = (to: ExowattProductRoute) => {
    if (isMobile) setOpenMobile(false);
    void router.navigate({ to });
  };

  const orchestratorEntry: ReadonlyArray<ExowattSidebarNavEntry> = orchestratorTab
    ? [
        {
          id: "orchestrator",
          label: "Orchestrator",
          icon: RadarIcon,
          isActive: pathname === "/orchestrator",
          onSelect: () => navigateTo("/orchestrator"),
        },
      ]
    : [];

  return (
    <ExowattSidebarNavGroup
      entries={[
        ...orchestratorEntry,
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
