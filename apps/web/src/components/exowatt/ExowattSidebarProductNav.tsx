import { BotIcon, PaintbrushIcon } from "lucide-react";
import { useLocation, useRouter } from "@tanstack/react-router";

import { useSidebar } from "../ui/sidebar";
import { ExowattSidebarNavGroup } from "./ExowattSidebarNavGroup";

type ExowattProductRoute = "/agents" | "/customize";

/**
 * Self-contained P3 navigation (Agents, Customize) so both upstream sidebars
 * (the default flat list and the legacy per-project tree) mount the same rows
 * with a one-line insertion.
 */
export function ExowattSidebarProductNav() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebar();
  const navigateTo = (to: ExowattProductRoute) => {
    if (isMobile) {
      setOpenMobile(false);
    }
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
          icon: PaintbrushIcon,
          isActive: pathname === "/customize" || pathname.startsWith("/customize/"),
          onSelect: () => navigateTo("/customize"),
        },
      ]}
    />
  );
}
