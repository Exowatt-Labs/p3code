import { BotIcon, Grid2x2PlusIcon, SearchIcon, SendIcon } from "lucide-react";
import { useLocation, useRouter } from "@tanstack/react-router";

import { openCommandPalette } from "../../commandPaletteBus";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { startNewThreadFromContext } from "../../lib/chatThreadActions";
import { useSidebar } from "../ui/sidebar";
import { ExowattSidebarNavGroup } from "./ExowattSidebarNavGroup";

type ExowattProductRoute = "/agents" | "/customize";

/**
 * Cursor-style sidebar top: a vertical list of icon + label rows (New Chat,
 * Search, Agents, Customize). New Chat is the same action as the chat.new
 * shortcut; Search opens the command palette's thread search.
 */
export function ExowattSidebarTopNav({
  newThreadShortcutLabel = null,
  searchShortcutLabel = null,
}: {
  readonly newThreadShortcutLabel?: string | null;
  readonly searchShortcutLabel?: string | null;
}) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebar();
  const { activeDraftThread, activeThread, defaultProjectRef, handleNewThread } =
    useHandleNewThread();
  const canCreateThread = defaultProjectRef !== null || activeThread != null;

  const closeMobileSidebar = () => {
    if (isMobile) {
      setOpenMobile(false);
    }
  };
  const navigateTo = (to: ExowattProductRoute) => {
    closeMobileSidebar();
    void router.navigate({ to });
  };

  return (
    <ExowattSidebarNavGroup
      entries={[
        {
          id: "new-chat",
          label: "New Chat",
          icon: SendIcon,
          isActive: false,
          disabled: !canCreateThread,
          shortcutLabel: newThreadShortcutLabel,
          testId: "exowatt-sidebar-new-chat",
          onSelect: () => {
            closeMobileSidebar();
            void startNewThreadFromContext({
              activeDraftThread,
              activeThread: activeThread ?? undefined,
              defaultProjectRef,
              handleNewThread,
            });
          },
        },
        {
          id: "search",
          label: "Search",
          icon: SearchIcon,
          isActive: false,
          shortcutLabel: searchShortcutLabel,
          testId: "command-palette-trigger",
          onSelect: () => openCommandPalette(),
        },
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
