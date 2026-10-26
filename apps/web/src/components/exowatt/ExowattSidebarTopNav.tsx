import { Grid2x2PlusIcon, RadarIcon } from "lucide-react";
import { useLocation, useRouter } from "@tanstack/react-router";

import { useClientSettings } from "../../hooks/useSettings";
import { useSidebar } from "../ui/sidebar";
import { type ExowattSidebarNavEntry, ExowattSidebarNavGroup } from "./ExowattSidebarNavGroup";

type ExowattProductRoute = "/orchestrator" | "/settings/customize";

/**
 * Exowatt: the P3 product pages above upstream's thread header. Customize
 * opens Settings › Customize (appearance, pets, harness MCP and assets). The
 * experimental Orchestrator tab sits on top while `exowatt.orchestratorTab`
 * is on.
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
          id: "customize",
          label: "Customize",
          icon: Grid2x2PlusIcon,
          isActive: pathname.startsWith("/settings/customize"),
          onSelect: () => navigateTo("/settings/customize"),
        },
      ]}
    />
  );
}
