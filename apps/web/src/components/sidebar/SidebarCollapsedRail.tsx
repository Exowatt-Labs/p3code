import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import { SquarePenIcon } from "lucide-react";

import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { useUiStateStore } from "../../uiStateStore";
import { ExowattRailBots } from "../exowatt/ExowattSidebarBots"; // exowatt: pinned FluxBots
import { ProjectFavicon } from "../ProjectFavicon";
import { scrollSidebarToTop, startSidebarNewThread } from "../Sidebar.logic";
import { Button } from "../ui/button";
import { useSidebar } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SidebarP3Cloud } from "./SidebarP3Cloud";

// shortcut: the rail shows the first projects in the sidebar's own order; the open sidebar has the rest.
const RAIL_PROJECT_LIMIT = 8;

/**
 * What the collapsed sidebar keeps on screen below its toggle: one avatar per project, which
 * opens the sidebar scoped to that project, the New thread button, then the pinned FluxBots.
 */
export function SidebarCollapsedRailItems() {
  const { setOpen } = useSidebar();
  const projectGroups = useSidebarProjectGroups();
  const openGroups = pickableProjectGroups(projectGroups);
  const newThreadContext = useHandleNewThread();
  const setProjectScopeKeys = useUiStateStore((store) => store.setSidebarProjectScopeKeys);
  const clearSelection = useThreadSelectionStore((store) => store.clearSelection);
  const currentProject = newThreadContext.activeThread ?? newThreadContext.activeDraftThread;

  // Same as picking the project in the sidebar's own filter: a new list starts at the top.
  const showProject = (projectKey: string) => {
    clearSelection();
    setProjectScopeKeys([projectKey]);
    scrollSidebarToTop(document.querySelector("[data-app-sidebar] [data-slot=sidebar-content]"));
    setOpen(true);
  };

  return (
    <>
      {openGroups.length > 0 ? (
        <>
          <span aria-hidden className="h-px w-4 shrink-0 bg-foreground/10" />
          {/* Short windows scroll the avatars; the toggle and New thread stay put. */}
          <div className="-my-1 flex min-h-0 flex-col items-center gap-2 overflow-y-auto py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {openGroups.slice(0, RAIL_PROJECT_LIMIT).map((group) => {
              const current =
                currentProject != null &&
                group.memberProjectRefs.some(
                  (ref) =>
                    ref.environmentId === currentProject.environmentId &&
                    ref.projectId === currentProject.projectId,
                );
              return (
                <Tooltip key={group.projectKey}>
                  <TooltipTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Show ${group.displayName} threads`}
                        aria-current={current || undefined}
                        // The ghost button's pressed fill marks the open thread's project.
                        data-pressed={current || undefined}
                        onClick={() => showProject(group.projectKey)}
                      />
                    }
                  >
                    <ProjectFavicon project={group} className="size-5 rounded-sm" />
                  </TooltipTrigger>
                  <TooltipPopup side="right">{group.displayName}</TooltipPopup>
                </Tooltip>
              );
            })}
          </div>
        </>
      ) : null}
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="New thread"
              className="shrink-0"
              disabled={projectGroups.length === 0}
              onClick={(event) =>
                startSidebarNewThread(
                  {
                    activeDraftThread: newThreadContext.activeDraftThread,
                    activeThread: newThreadContext.activeThread ?? undefined,
                    defaultProjectRef: newThreadContext.defaultProjectRef,
                    handleNewThread: newThreadContext.handleNewThread,
                  },
                  {
                    shiftKey: event.shiftKey,
                    pickableProjectCount: openGroups.length,
                    projectCount: projectGroups.length,
                  },
                )
              }
            />
          }
        >
          <SquarePenIcon className="size-4" />
        </TooltipTrigger>
        <TooltipPopup side="right">New thread</TooltipPopup>
      </Tooltip>
      <ExowattRailBots />
    </>
  );
}

/** The account avatar the collapsed sidebar pins to the bottom-left corner, under the sidebar as it slides out. */
export function SidebarCollapsedRailAccount() {
  return (
    <div className="fixed bottom-4 left-[calc((var(--sidebar-collapsed-width)-2rem)/2)] z-5">
      <SidebarP3Cloud compact />
    </div>
  );
}
