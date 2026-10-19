import { isElectron } from "../../env";
import { SidebarInset } from "../ui/sidebar";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { ExowattAgentwatchPanel } from "./ExowattAgentwatchPanel";
import { ExowattMyBoardPanel } from "./ExowattMyBoardPanel";
import { useExowattAgentsSections } from "./useExowattAgentsSections";

/**
 * Exowatt: /agents. The feads Agentwatch and My board panels, stacked and
 * individually foldable. P3's own agent fleet list was retired with
 * orchestration v2; per-thread subagents live in the thread itself.
 */
export function ExowattAgentsPage() {
  const sections = useExowattAgentsSections();

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none isolate">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground">
        <WorkspacePageHeader electron={isElectron}>
          <WorkspaceBreadcrumb ariaLabel="Agents breadcrumb" className="min-w-0">
            <WorkspaceBreadcrumbItem current>
              <h1>Agents</h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
        </WorkspacePageHeader>

        <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto overscroll-y-contain">
          <div className="mx-auto flex w-full max-w-5xl flex-col gap-1 px-3 pt-3 pb-10 sm:px-4">
            <ExowattAgentwatchPanel
              collapsed={sections.isCollapsed("agentwatch")}
              onToggle={sections.toggle}
            />
            <ExowattMyBoardPanel
              collapsed={sections.isCollapsed("my-board")}
              onToggle={sections.toggle}
            />
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}
