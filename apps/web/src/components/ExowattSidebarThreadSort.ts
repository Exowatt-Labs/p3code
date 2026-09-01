import type {
  ExowattSidebarThreadFilter,
  ExowattSidebarThreadSortMode,
} from "@t3tools/contracts/settings";

export type ExowattSidebarThreadStatusGroup = "running" | "needs-attention" | "idle";

export interface ExowattSidebarSortableThread {
  readonly id: string;
  readonly title: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly latestUserMessageAt?: string | null;
  readonly latestTurn?: {
    readonly state: "running" | "interrupted" | "completed" | "error";
    readonly requestedAt: string;
    readonly startedAt: string | null;
    readonly completedAt: string | null;
  } | null;
  readonly session?: {
    readonly status:
      | "idle"
      | "starting"
      | "running"
      | "ready"
      | "interrupted"
      | "stopped"
      | "error";
    readonly updatedAt: string;
  } | null;
  readonly backgroundLiveness?: "working" | "monitoring" | null | undefined;
  readonly hasPendingApprovals?: boolean;
  readonly hasPendingUserInput?: boolean;
  readonly pinnedAt?: string | null | undefined;
}

interface ExowattSidebarThreadSortOptions<T extends ExowattSidebarSortableThread> {
  readonly mode: ExowattSidebarThreadSortMode;
  readonly groupByProject?: boolean;
  readonly getProjectGroupKey?: (thread: T) => string;
}

const NAME_COLLATOR = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

const STATUS_RANK: Record<ExowattSidebarThreadStatusGroup, number> = {
  running: 0,
  "needs-attention": 1,
  idle: 2,
};

function timestampMs(value: string | null | undefined): number {
  if (value == null) return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

export function exowattSidebarLastActivityMs(thread: ExowattSidebarSortableThread): number {
  return Math.max(
    timestampMs(thread.updatedAt),
    timestampMs(thread.latestUserMessageAt),
    timestampMs(thread.latestTurn?.requestedAt),
    timestampMs(thread.latestTurn?.startedAt),
    timestampMs(thread.latestTurn?.completedAt),
    timestampMs(thread.session?.updatedAt),
    timestampMs(thread.createdAt),
  );
}

export function resolveExowattSidebarThreadStatusGroup(
  thread: ExowattSidebarSortableThread,
): ExowattSidebarThreadStatusGroup {
  if (
    thread.session?.status === "starting" ||
    thread.session?.status === "running" ||
    thread.latestTurn?.state === "running" ||
    thread.backgroundLiveness === "working" ||
    thread.backgroundLiveness === "monitoring"
  ) {
    return "running";
  }
  if (
    thread.hasPendingApprovals === true ||
    thread.hasPendingUserInput === true ||
    thread.session?.status === "error" ||
    thread.latestTurn?.state === "error"
  ) {
    return "needs-attention";
  }
  return "idle";
}

export function compareExowattSidebarThreads<T extends ExowattSidebarSortableThread>(
  left: T,
  right: T,
  options: ExowattSidebarThreadSortOptions<T>,
): number {
  if (options.groupByProject === true && options.getProjectGroupKey) {
    const groupComparison = NAME_COLLATOR.compare(
      options.getProjectGroupKey(left),
      options.getProjectGroupKey(right),
    );
    if (groupComparison !== 0) return groupComparison;
  }

  let comparison = 0;
  switch (options.mode) {
    case "activity":
      comparison = exowattSidebarLastActivityMs(right) - exowattSidebarLastActivityMs(left);
      break;
    case "created_at":
      comparison = timestampMs(right.createdAt) - timestampMs(left.createdAt);
      break;
    case "name":
      comparison = NAME_COLLATOR.compare(left.title, right.title);
      break;
    case "status":
      comparison =
        STATUS_RANK[resolveExowattSidebarThreadStatusGroup(left)] -
          STATUS_RANK[resolveExowattSidebarThreadStatusGroup(right)] ||
        exowattSidebarLastActivityMs(right) - exowattSidebarLastActivityMs(left);
      break;
  }

  return (
    comparison || NAME_COLLATOR.compare(left.title, right.title) || left.id.localeCompare(right.id)
  );
}

export function sortExowattSidebarThreads<T extends ExowattSidebarSortableThread>(
  threads: readonly T[],
  options: ExowattSidebarThreadSortOptions<T>,
): T[] {
  const pinned: T[] = [];
  const unpinned: T[] = [];
  for (const thread of threads) {
    (thread.pinnedAt == null ? unpinned : pinned).push(thread);
  }
  return [
    ...pinned,
    ...unpinned.toSorted((left, right) => compareExowattSidebarThreads(left, right, options)),
  ];
}

export function matchesExowattSidebarThreadFilter(
  thread: ExowattSidebarSortableThread,
  filter: ExowattSidebarThreadFilter,
): boolean {
  switch (filter) {
    case "all":
      return true;
    case "pinned":
      return thread.pinnedAt != null;
    case "running":
      return resolveExowattSidebarThreadStatusGroup(thread) === "running";
    case "needs-attention":
      return resolveExowattSidebarThreadStatusGroup(thread) === "needs-attention";
  }
}

/**
 * The legacy per-project tree lists one project's threads at a time, so
 * grouping is implicit: apply the filter, then the chosen sort with pinned
 * threads first.
 */
export function orderExowattSidebarProjectThreads<T extends ExowattSidebarSortableThread>(
  threads: readonly T[],
  options: {
    readonly mode: ExowattSidebarThreadSortMode;
    readonly filter: ExowattSidebarThreadFilter;
  },
): T[] {
  const matching =
    options.filter === "all"
      ? threads
      : threads.filter((thread) => matchesExowattSidebarThreadFilter(thread, options.filter));
  return sortExowattSidebarThreads(matching, { mode: options.mode });
}
