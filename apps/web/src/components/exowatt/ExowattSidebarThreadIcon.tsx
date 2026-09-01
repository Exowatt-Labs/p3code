import type { EnvironmentId } from "@t3tools/contracts";
import { MessageSquareIcon } from "lucide-react";

import type { SidebarThreadSummary } from "../../types";
import {
  ExowattIconStatusIndicator,
  resolveExowattThreadStatus,
} from "../ExowattIconStatusIndicator";
import { ProjectFavicon } from "../ProjectFavicon";
import { resolveSidebarThreadStatus } from "../Sidebar.logic";

/**
 * The PR #22 icon + status light combo as one drop-in so every sidebar variant
 * (default flat list and legacy per-project tree) shows the same thread glyph.
 */
export function ExowattSidebarThreadIcon({
  thread,
  projectCwd,
  faviconPath,
  dimmed = false,
}: {
  readonly thread: Pick<
    SidebarThreadSummary,
    "hasPendingApprovals" | "hasPendingUserInput" | "session" | "backgroundLiveness" | "latestTurn"
  > & { readonly environmentId: EnvironmentId };
  readonly projectCwd: string | null;
  readonly faviconPath: string | null | undefined;
  readonly dimmed?: boolean;
}) {
  const statusLight = resolveExowattThreadStatus({
    sidebarStatus: resolveSidebarThreadStatus(thread),
    latestTurnState: thread.latestTurn?.state ?? null,
  });
  return (
    <ExowattIconStatusIndicator status={statusLight} compact>
      <span
        className={
          dimmed
            ? "shrink-0 opacity-40 grayscale transition-opacity group-hover/menu-sub-item:opacity-100 group-hover/menu-sub-item:grayscale-0"
            : "shrink-0"
        }
        data-exowatt-sidebar-thread-icon=""
      >
        <ProjectFavicon
          environmentId={thread.environmentId}
          cwd={projectCwd ?? ""}
          faviconPath={faviconPath}
          className="size-4"
          fallbackIcon={MessageSquareIcon}
        />
      </span>
    </ExowattIconStatusIndicator>
  );
}
