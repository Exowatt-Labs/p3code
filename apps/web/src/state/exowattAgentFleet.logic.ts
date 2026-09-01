/**
 * Exowatt Agents fleet page: pure derivation over the per-thread subagent fold.
 *
 * Everything here is a plain function of already-loaded client state — thread
 * shells, projects, and the RuntimeSubagent roster each tracked thread's
 * activities fold into. No RPC, no clocks other than the `now` a caller
 * passes in, so the page logic is testable and the atom layer stays thin.
 */
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  isActiveSubagentStatus,
  type RuntimeSubagent,
  type RuntimeSubagentStatus,
} from "@t3tools/client-runtime/state/subagentRuntime";
import type { ScopedThreadRef } from "@t3tools/contracts";

import type { ExowattStatusLightState } from "~/components/ExowattIconStatusIndicator";

/** Coarse fleet status: one bucket per status light plus the two nonterminal live-ish states. */
export type ExowattFleetStatus =
  | "running"
  | "waiting"
  | "idle"
  | "completed"
  | "failed"
  | "cancelled";

export const EXOWATT_FLEET_STATUS_ORDER: ReadonlyArray<ExowattFleetStatus> = [
  "running",
  "waiting",
  "idle",
  "failed",
  "cancelled",
  "completed",
];

export const EXOWATT_FLEET_STATUS_LABELS: Record<ExowattFleetStatus, string> = {
  running: "Running",
  waiting: "Waiting",
  idle: "Idle",
  completed: "Done",
  failed: "Error",
  cancelled: "Cancelled",
};

/** Fleet status → shared status light. Waiting shows as idle (gray) like the sidebar does. */
export function fleetStatusToLight(status: ExowattFleetStatus): ExowattStatusLightState {
  switch (status) {
    case "running":
      return "running";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    case "waiting":
    case "idle":
      return "idle";
  }
}

export function toFleetStatus(status: RuntimeSubagentStatus): ExowattFleetStatus {
  switch (status) {
    case "pending":
    case "running":
      return "running";
    case "waiting":
      return "waiting";
    case "idle":
      return "idle";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
    case "interrupted":
      return "cancelled";
  }
}

/**
 * How many threads the fleet subscribes to at once. Each tracked thread costs
 * one detail subscription (windowed snapshot + live stream), so this bounds
 * the page's cost on a workspace with hundreds of threads. Live threads sort
 * first and are never the ones dropped by the cap.
 */
export const EXOWATT_FLEET_TRACKED_THREAD_LIMIT = 30;
/** Threads updated within this window are tracked even when settled, so "done today" has data. */
export const EXOWATT_FLEET_RECENT_WINDOW_MS = 24 * 60 * 60 * 1000;

export function isThreadLive(shell: EnvironmentThreadShell): boolean {
  return shell.backgroundLiveness === "working" || shell.latestTurn?.state === "running";
}

/**
 * Picks the threads whose subagent state the fleet should observe: every live
 * thread, then the most recently updated settled ones inside the recency
 * window, capped. Archived and deleted threads are never tracked.
 */
export function selectFleetTrackedThreads(
  shells: ReadonlyArray<EnvironmentThreadShell>,
  now: number,
  options?: { readonly limit?: number; readonly recentWindowMs?: number },
): ReadonlyArray<EnvironmentThreadShell> {
  const limit = options?.limit ?? EXOWATT_FLEET_TRACKED_THREAD_LIMIT;
  const recentWindowMs = options?.recentWindowMs ?? EXOWATT_FLEET_RECENT_WINDOW_MS;
  const cutoff = now - recentWindowMs;
  const candidates = shells.filter((shell) => {
    if (shell.archivedAt !== null) return false;
    if (isThreadLive(shell)) return true;
    const updatedAt = Date.parse(shell.updatedAt);
    return !Number.isNaN(updatedAt) && updatedAt >= cutoff;
  });
  return candidates
    .slice()
    .sort((a, b) => {
      const liveDelta = Number(isThreadLive(b)) - Number(isThreadLive(a));
      if (liveDelta !== 0) return liveDelta;
      return b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);
    })
    .slice(0, limit);
}

export interface ExowattFleetThreadSource {
  readonly shell: EnvironmentThreadShell;
  readonly agents: ReadonlyArray<RuntimeSubagent>;
}

export interface ExowattFleetRow {
  /** Stable across updates: thread key + agent id. */
  readonly key: string;
  readonly agent: RuntimeSubagent;
  readonly status: ExowattFleetStatus;
  readonly threadRef: ScopedThreadRef;
  readonly threadTitle: string;
  readonly projectKey: string;
  readonly projectTitle: string;
  /** Provider instance routing key of the parent thread (e.g. "phi", "claude"). */
  readonly harness: string;
  readonly harnessLabel: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly lastActivityAt: string;
  /** Wall-clock duration so far (live) or of the run (settled); null before the first start. */
  readonly durationMs: number | null;
}

export function fleetProjectKey(environmentId: string, projectId: string): string {
  return `${environmentId}:${projectId}`;
}

/** "phi" → "Phi", "claude_openrouter" → "Claude Openrouter". */
export function formatHarnessLabel(instanceId: string): string {
  return instanceId
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

export function fleetDurationMs(agent: RuntimeSubagent, now: number): number | null {
  if (!agent.startedAt) return null;
  const start = Date.parse(agent.startedAt);
  if (Number.isNaN(start)) return null;
  const live = isActiveSubagentStatus(agent.status);
  const end = live || !agent.completedAt ? now : Date.parse(agent.completedAt);
  if (Number.isNaN(end)) return null;
  return Math.max(0, end - start);
}

/**
 * A workflow coordinator with member rows is a container, not work of its own
 * (the members carry the status); it is dropped from the fleet the same way
 * the per-thread Agents panel excludes it from its counts.
 */
function isContainerWorkflow(agent: RuntimeSubagent, agents: ReadonlyArray<RuntimeSubagent>) {
  return agent.kind === "workflow" && agents.some((other) => other.parentAgentId === agent.id);
}

export function buildFleetRows(input: {
  readonly sources: ReadonlyArray<ExowattFleetThreadSource>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly now: number;
}): ReadonlyArray<ExowattFleetRow> {
  const projectTitles = new Map<string, string>();
  for (const project of input.projects) {
    projectTitles.set(fleetProjectKey(project.environmentId, project.id), project.title);
  }
  const rows: ExowattFleetRow[] = [];
  for (const { shell, agents } of input.sources) {
    const threadRef: ScopedThreadRef = { environmentId: shell.environmentId, threadId: shell.id };
    const projectKey = fleetProjectKey(shell.environmentId, shell.projectId);
    const harness = shell.modelSelection.instanceId;
    const harnessLabel = formatHarnessLabel(harness);
    for (const agent of agents) {
      if (isContainerWorkflow(agent, agents)) continue;
      rows.push({
        key: `${shell.environmentId}:${shell.id}:${agent.id}`,
        agent,
        status: toFleetStatus(agent.status),
        threadRef,
        threadTitle: shell.title,
        projectKey,
        projectTitle: projectTitles.get(projectKey) ?? "Unknown project",
        harness,
        harnessLabel,
        startedAt: agent.startedAt,
        completedAt: agent.completedAt,
        lastActivityAt: agent.updatedAt,
        durationMs: fleetDurationMs(agent, input.now),
      });
    }
  }
  return rows;
}

export type ExowattFleetStatusFilter = "all" | "live" | ExowattFleetStatus;

export interface ExowattFleetFilters {
  readonly status: ExowattFleetStatusFilter;
  /** fleetProjectKey or "all". */
  readonly project: string;
  /** Harness instance id or "all". */
  readonly harness: string;
}

export const EXOWATT_FLEET_DEFAULT_FILTERS: ExowattFleetFilters = {
  status: "all",
  project: "all",
  harness: "all",
};

export function isFleetStatusLive(status: ExowattFleetStatus): boolean {
  return status === "running" || status === "waiting";
}

export function filterFleetRows(
  rows: ReadonlyArray<ExowattFleetRow>,
  filters: ExowattFleetFilters,
): ReadonlyArray<ExowattFleetRow> {
  return rows.filter((row) => {
    if (filters.status === "live" ? !isFleetStatusLive(row.status) : false) return false;
    if (filters.status !== "all" && filters.status !== "live" && row.status !== filters.status) {
      return false;
    }
    if (filters.project !== "all" && row.projectKey !== filters.project) return false;
    if (filters.harness !== "all" && row.harness !== filters.harness) return false;
    return true;
  });
}

export type ExowattFleetSort = "activity" | "status";

const STATUS_RANK = new Map(EXOWATT_FLEET_STATUS_ORDER.map((status, index) => [status, index]));

/** Newest activity first; the status sort ranks live work ahead of settled work before that. */
export function sortFleetRows(
  rows: ReadonlyArray<ExowattFleetRow>,
  sort: ExowattFleetSort,
): ReadonlyArray<ExowattFleetRow> {
  return rows.slice().sort((a, b) => {
    if (sort === "status") {
      const rankDelta = (STATUS_RANK.get(a.status) ?? 99) - (STATUS_RANK.get(b.status) ?? 99);
      if (rankDelta !== 0) return rankDelta;
    }
    return b.lastActivityAt.localeCompare(a.lastActivityAt) || a.key.localeCompare(b.key);
  });
}

export interface ExowattFleetThreadGroup {
  readonly key: string;
  readonly threadRef: ScopedThreadRef;
  readonly threadTitle: string;
  readonly projectTitle: string;
  readonly harnessLabel: string;
  readonly rows: ReadonlyArray<ExowattFleetRow>;
  readonly liveCount: number;
  /** Newest `lastActivityAt` across the group's rows. */
  readonly lastActivityAt: string;
}

/** Groups already-sorted rows by parent thread, keeping first-appearance order. */
export function groupFleetRowsByThread(
  rows: ReadonlyArray<ExowattFleetRow>,
): ReadonlyArray<ExowattFleetThreadGroup> {
  const groups = new Map<
    string,
    {
      group: Omit<ExowattFleetThreadGroup, "rows" | "liveCount" | "lastActivityAt">;
      rows: ExowattFleetRow[];
    }
  >();
  for (const row of rows) {
    const key = `${row.threadRef.environmentId}:${row.threadRef.threadId}`;
    const existing = groups.get(key);
    if (existing) {
      existing.rows.push(row);
      continue;
    }
    groups.set(key, {
      group: {
        key,
        threadRef: row.threadRef,
        threadTitle: row.threadTitle,
        projectTitle: row.projectTitle,
        harnessLabel: row.harnessLabel,
      },
      rows: [row],
    });
  }
  return Array.from(groups.values()).map(({ group, rows: groupRows }) => ({
    ...group,
    rows: groupRows,
    liveCount: groupRows.filter((row) => isFleetStatusLive(row.status)).length,
    lastActivityAt: groupRows.reduce(
      (latest, row) => (row.lastActivityAt > latest ? row.lastActivityAt : latest),
      groupRows[0]!.lastActivityAt,
    ),
  }));
}

export interface ExowattFleetSummary {
  readonly running: number;
  readonly waiting: number;
  readonly doneToday: number;
  readonly failedToday: number;
  readonly total: number;
  /** Distinct parent threads represented in the fleet. */
  readonly threads: number;
}

export function startOfLocalDay(now: number): number {
  const date = new Date(now);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** Counts over the unfiltered fleet; "today" is the local calendar day. */
export function summarizeFleet(
  rows: ReadonlyArray<ExowattFleetRow>,
  now: number,
): ExowattFleetSummary {
  const dayStart = startOfLocalDay(now);
  let running = 0;
  let waiting = 0;
  let doneToday = 0;
  let failedToday = 0;
  const threads = new Set<string>();
  for (const row of rows) {
    threads.add(`${row.threadRef.environmentId}:${row.threadRef.threadId}`);
    if (row.status === "running") running += 1;
    else if (row.status === "waiting") waiting += 1;
    else if (row.status === "completed" || row.status === "failed") {
      const completedAt = row.completedAt ? Date.parse(row.completedAt) : Number.NaN;
      if (!Number.isNaN(completedAt) && completedAt >= dayStart) {
        if (row.status === "completed") doneToday += 1;
        else failedToday += 1;
      }
    }
  }
  return { running, waiting, doneToday, failedToday, total: rows.length, threads: threads.size };
}

export interface ExowattFleetOption {
  readonly value: string;
  readonly label: string;
}

/** Distinct harnesses present in the fleet, alphabetical by label. */
export function fleetHarnessOptions(
  rows: ReadonlyArray<ExowattFleetRow>,
): ReadonlyArray<ExowattFleetOption> {
  const seen = new Map<string, string>();
  for (const row of rows) {
    if (!seen.has(row.harness)) seen.set(row.harness, row.harnessLabel);
  }
  return Array.from(seen, ([value, label]) => ({ value, label })).sort((a, b) =>
    a.label.localeCompare(b.label),
  );
}

/** Distinct projects present in the fleet, alphabetical by title. */
export function fleetProjectOptions(
  rows: ReadonlyArray<ExowattFleetRow>,
): ReadonlyArray<ExowattFleetOption> {
  const seen = new Map<string, string>();
  for (const row of rows) {
    if (!seen.has(row.projectKey)) seen.set(row.projectKey, row.projectTitle);
  }
  return Array.from(seen, ([value, label]) => ({ value, label })).sort((a, b) =>
    a.label.localeCompare(b.label),
  );
}

/** "42s", "3m 05s", "1h 12m". */
export function formatFleetDuration(durationMs: number): string {
  const seconds = Math.max(0, Math.floor(durationMs / 1000));
  const minutes = Math.floor(seconds / 60);
  if (minutes === 0) return `${seconds}s`;
  const hours = Math.floor(minutes / 60);
  if (hours === 0) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}
