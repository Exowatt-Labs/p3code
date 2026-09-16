import {
  fallbackSubagentIconName,
  isSubagentIconName,
  type SubagentIconName,
} from "@t3tools/contracts";
import { MessageSquareIcon } from "lucide-react";

import type { SidebarThreadSummary } from "../../types";
import {
  ExowattIconStatusIndicator,
  resolveExowattThreadStatus,
  type ExowattStatusLightState,
} from "../ExowattIconStatusIndicator";
import { resolveSidebarThreadStatus } from "../Sidebar.logic";
import { SubagentIcon } from "../SubagentIcon";
import { cn } from "~/lib/utils";

/** Mirrors the server's DEFAULT_THREAD_TITLE; untitled threads get no semantic guess. */
const EXOWATT_DEFAULT_THREAD_TITLE = "New thread";

/**
 * The icon a thread row shows right now: the persisted Luna choice when it has
 * landed, otherwise the same deterministic semantic fallback the subagent icons
 * use, derived from the title so it stays stable until the real pick arrives.
 * Null means "nothing to say yet" and renders the generic chat glyph.
 */
export function resolveExowattSidebarThreadIconName(thread: {
  readonly icon?: SubagentIconName | null | undefined;
  readonly title: string;
}): SubagentIconName | null {
  if (isSubagentIconName(thread.icon)) {
    return thread.icon;
  }
  const title = thread.title.trim();
  if (title.length === 0 || title === EXOWATT_DEFAULT_THREAD_TITLE) {
    return null;
  }
  return fallbackSubagentIconName(title);
}

/**
 * The PR #22 icon + status light combo as one drop-in so every sidebar variant
 * (default flat list and legacy per-project tree) shows the same thread glyph.
 * Since the thread-icon work each thread carries its own Luna-selected Lucide
 * icon instead of inheriting the project favicon.
 */
export function ExowattSidebarThreadIcon({
  thread,
  className,
  statusLightOverride,
  statusLightLabel,
}: {
  readonly thread: Pick<
    SidebarThreadSummary,
    | "hasPendingApprovals"
    | "hasPendingUserInput"
    | "session"
    | "backgroundLiveness"
    | "latestTurn"
    | "title"
    | "icon"
  >;
  /** Extra classes for the icon slot, e.g. the settled-row dimming treatment. */
  readonly className?: string;
  /** Collapsed relationship parents surface hidden child activity here. */
  readonly statusLightOverride?: ExowattStatusLightState | undefined;
  readonly statusLightLabel?: string | undefined;
}) {
  const statusLight =
    statusLightOverride ??
    resolveExowattThreadStatus({
      sidebarStatus: resolveSidebarThreadStatus(thread),
      latestTurnState: thread.latestTurn?.state ?? null,
    });
  const iconName = resolveExowattSidebarThreadIconName(thread);
  return (
    <ExowattIconStatusIndicator status={statusLight} label={statusLightLabel} compact>
      <span
        className={cn("shrink-0", className)}
        data-exowatt-sidebar-thread-icon={iconName ?? "default"}
        data-exowatt-sidebar-thread-icon-source={
          isSubagentIconName(thread.icon) ? "selected" : iconName ? "fallback" : "default"
        }
      >
        <SubagentIcon
          name={iconName}
          className="size-4 shrink-0 text-icon-muted"
          fallbackIcon={MessageSquareIcon}
        />
      </span>
    </ExowattIconStatusIndicator>
  );
}
