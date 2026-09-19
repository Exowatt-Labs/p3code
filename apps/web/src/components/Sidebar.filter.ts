import type { ExowattSidebarFilterWindow } from "@t3tools/contracts/settings";

import { getThreadSortTimestamp, toSortableTimestamp } from "../lib/threadSort";
import type { SidebarThreadSummary } from "../types";
import { resolveThreadStatusPill } from "./Sidebar.logic";

/**
 * P3 sidebar filters: the state behind the filter control that sits next to the
 * sort control in the sidebar header. Pure — the component and `Sidebar.tsx`
 * only read these helpers, so every boundary is unit-testable.
 */
export interface ExowattSidebarFilterState {
  /** Activity window a thread must fall inside to stay visible. */
  readonly window: ExowattSidebarFilterWindow;
  /** Only projects and threads on this client's own (primary) environment. */
  readonly thisDeviceOnly: boolean;
  /** Only threads waiting on the user. */
  readonly needsMeOnly: boolean;
  /** Drop the Settled shelf entirely. */
  readonly hideSettled: boolean;
}

export const EXOWATT_SIDEBAR_FILTER_DEFAULTS: ExowattSidebarFilterState = {
  window: "all",
  thisDeviceOnly: false,
  needsMeOnly: false,
  hideSettled: false,
};

const HOUR_MS = 60 * 60 * 1000;

const WINDOW_DURATION_MS: Record<ExowattSidebarFilterWindow, number | null> = {
  all: null,
  "24h": 24 * HOUR_MS,
  "48h": 48 * HOUR_MS,
  "7d": 7 * 24 * HOUR_MS,
};

export const EXOWATT_SIDEBAR_FILTER_WINDOW_OPTIONS: readonly {
  readonly value: ExowattSidebarFilterWindow;
  readonly label: string;
}[] = [
  { value: "all", label: "All time" },
  { value: "24h", label: "Last 24 hours" },
  { value: "48h", label: "Last 48 hours" },
  { value: "7d", label: "Last 7 days" },
];

/** Window length in ms, or null for "All time" (no time filtering). */
export function exowattSidebarFilterWindowMs(window: ExowattSidebarFilterWindow): number | null {
  return WINDOW_DURATION_MS[window] ?? null;
}

/** How many of the four filters are away from their default — the badge count. */
export function countActiveExowattSidebarFilters(filter: ExowattSidebarFilterState): number {
  let count = 0;
  if (filter.window !== EXOWATT_SIDEBAR_FILTER_DEFAULTS.window) count += 1;
  if (filter.thisDeviceOnly) count += 1;
  if (filter.needsMeOnly) count += 1;
  if (filter.hideSettled) count += 1;
  return count;
}

export function isExowattSidebarFilterActive(filter: ExowattSidebarFilterState): boolean {
  return countActiveExowattSidebarFilters(filter) > 0;
}

/** Everything the filter needs from a sidebar thread row. */
export type ExowattSidebarFilterThread = Pick<
  SidebarThreadSummary,
  | "environmentId"
  | "createdAt"
  | "updatedAt"
  | "latestUserMessageAt"
  | "latestTurn"
  | "settledAt"
  | "hasActionableProposedPlan"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "interactionMode"
  | "session"
  | "backgroundLiveness"
>;

/**
 * "When was this thread last touched": the sidebar's own activity sort anchor
 * (latest user message, falling back to updatedAt/createdAt) widened by the
 * latest turn and settle stamps, so agent-side work counts as a touch too.
 */
export function resolveExowattSidebarActivityTimestamp(thread: ExowattSidebarFilterThread): number {
  let latest = getThreadSortTimestamp(thread, "updated_at");
  for (const candidate of [
    thread.latestTurn?.requestedAt,
    thread.latestTurn?.startedAt,
    thread.latestTurn?.completedAt,
    thread.settledAt,
    thread.updatedAt,
  ]) {
    const parsed = toSortableTimestamp(candidate ?? undefined);
    if (parsed !== null && parsed > latest) latest = parsed;
  }
  return latest;
}

/** The status labels the sidebar's needs-you indicator lights up for. */
const NEEDS_ME_STATUS_LABELS: ReadonlySet<string> = new Set([
  "Pending Approval",
  "Awaiting Input",
  "Plan Ready",
]);

/** Reuses the row status pill so "Needs me" can never drift from the badge. */
export function exowattSidebarThreadNeedsUser(thread: ExowattSidebarFilterThread): boolean {
  const pill = resolveThreadStatusPill({ thread });
  return pill !== null && NEEDS_ME_STATUS_LABELS.has(pill.label);
}

export interface ExowattSidebarFilterContext {
  readonly filter: ExowattSidebarFilterState;
  readonly nowMs: number;
  /** This client's own server. Null (not yet resolved) disables "This device only". */
  readonly primaryEnvironmentId: string | null;
}

export function threadPassesExowattSidebarFilter(
  input: ExowattSidebarFilterContext & {
    readonly thread: ExowattSidebarFilterThread;
    /** The thread currently open: never hidden, whatever the filters say. */
    readonly isCurrentThread?: boolean;
    /** Whether this row sits on the Settled shelf. */
    readonly isSettled?: boolean;
  },
): boolean {
  if (input.isCurrentThread === true) return true;
  const { filter } = input;
  if (filter.hideSettled && input.isSettled === true) return false;
  if (
    filter.thisDeviceOnly &&
    input.primaryEnvironmentId !== null &&
    input.thread.environmentId !== input.primaryEnvironmentId
  ) {
    return false;
  }
  if (filter.needsMeOnly && !exowattSidebarThreadNeedsUser(input.thread)) return false;
  const windowMs = exowattSidebarFilterWindowMs(filter.window);
  if (windowMs !== null) {
    const activityMs = resolveExowattSidebarActivityTimestamp(input.thread);
    // A thread with no parseable timestamp cannot be shown to be inside the
    // window, so a narrowed window drops it.
    if (!Number.isFinite(activityMs) || activityMs < input.nowMs - windowMs) return false;
  }
  return true;
}

export function filterExowattSidebarThreads<T extends ExowattSidebarFilterThread>(
  threads: readonly T[],
  input: ExowattSidebarFilterContext & {
    readonly isCurrentThread?: (thread: T) => boolean;
    readonly isSettled?: (thread: T) => boolean;
  },
): readonly T[] {
  if (!isExowattSidebarFilterActive(input.filter)) return threads;
  return threads.filter((thread) =>
    threadPassesExowattSidebarFilter({
      thread,
      filter: input.filter,
      nowMs: input.nowMs,
      primaryEnvironmentId: input.primaryEnvironmentId,
      isCurrentThread: input.isCurrentThread?.(thread) ?? false,
      isSettled: input.isSettled?.(thread) ?? false,
    }),
  );
}

/**
 * Projects are only filtered by "This device only" — a project whose threads
 * all fall outside the time window still renders, empty, exactly as the sidebar
 * renders any project with no threads.
 */
export function filterExowattSidebarProjects<T extends { readonly environmentId: string }>(
  projects: readonly T[],
  input: Pick<ExowattSidebarFilterContext, "filter" | "primaryEnvironmentId">,
): readonly T[] {
  const primaryEnvironmentId = input.primaryEnvironmentId;
  if (!input.filter.thisDeviceOnly || primaryEnvironmentId === null) return projects;
  return projects.filter((project) => project.environmentId === primaryEnvironmentId);
}
