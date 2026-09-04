import { LegendList, type LegendListRenderItemProps } from "@legendapp/list/react";
import {
  formatSubagentModelLabel,
  type RuntimeSubagent,
} from "@t3tools/client-runtime/state/subagentRuntime";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpRightIcon, BotIcon, LayersIcon, XIcon } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { isElectron } from "../../env";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { useProjects } from "../../state/entities";
import { useExowattAgentFleetSources } from "../../state/exowattAgentFleet";
import {
  buildFleetRows,
  EXOWATT_FLEET_DEFAULT_FILTERS,
  EXOWATT_FLEET_STATUS_LABELS,
  filterFleetRows,
  fleetHarnessOptions,
  fleetProjectOptions,
  fleetStatusToLight,
  formatFleetDuration,
  groupFleetRowsByThread,
  isFleetStatusLive,
  sortFleetRows,
  summarizeFleet,
  type ExowattFleetFilters,
  type ExowattFleetRow,
  type ExowattFleetSort,
  type ExowattFleetStatusFilter,
  type ExowattFleetThreadGroup,
} from "../../state/exowattAgentFleet.logic";
import { ExowattIconStatusIndicator } from "../ExowattIconStatusIndicator";
import { SubagentIcon } from "../SubagentIcon";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { Toggle } from "../ui/toggle";
import { Toggle as GroupToggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { ExowattAgentsSectionHeader } from "./ExowattAgentsSectionHeader";
import { ExowattAgentwatchPanel } from "./ExowattAgentwatchPanel";
import { ExowattMyBoardPanel } from "./ExowattMyBoardPanel";
import { useExowattAgentsSections } from "./useExowattAgentsSections";

const STATUS_FILTERS: ReadonlyArray<{ value: ExowattFleetStatusFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "live", label: "Live" },
  { value: "completed", label: "Done" },
  { value: "failed", label: "Errors" },
];

const SORT_OPTIONS: ReadonlyArray<{ value: ExowattFleetSort; label: string }> = [
  { value: "activity", label: "Recent activity" },
  { value: "status", label: "Status" },
];

type FleetListItem =
  | { readonly kind: "group"; readonly id: string; readonly group: ExowattFleetThreadGroup }
  | { readonly kind: "row"; readonly id: string; readonly row: ExowattFleetRow };

// One shared 1 Hz ticker for every live elapsed counter on the page, writing
// straight to the DOM so a fleet of running agents never re-renders React.
const tickSubscribers = new Set<() => void>();
let tickHandle: ReturnType<typeof setInterval> | null = null;
function subscribeTick(fn: () => void): () => void {
  tickSubscribers.add(fn);
  if (tickHandle === null) {
    tickHandle = setInterval(() => {
      for (const subscriber of tickSubscribers) subscriber();
    }, 1000);
  }
  return () => {
    tickSubscribers.delete(fn);
    if (tickSubscribers.size === 0 && tickHandle !== null) {
      clearInterval(tickHandle);
      tickHandle = null;
    }
  };
}

function formatClock(iso: string, now: number): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const sameDay = new Date(now).toDateString() === date.toDateString();
  return sameDay
    ? date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
}

function formatRelative(iso: string, now: number): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const delta = Math.max(0, now - ts);
  if (delta < 60_000) return "just now";
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)}m ago`;
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)}h ago`;
  return `${Math.floor(delta / 86_400_000)}d ago`;
}

function agentActivityText(agent: RuntimeSubagent): string | null {
  const live =
    agent.status === "running" || agent.status === "pending" || agent.status === "waiting";
  const text = live
    ? (agent.progress ??
      (agent.lastToolName ? `▸ ${agent.lastToolName}` : null) ??
      agent.result ??
      agent.error)
    : (agent.error ??
      agent.result ??
      agent.progress ??
      (agent.lastToolName ? `▸ ${agent.lastToolName}` : null));
  return text?.split("\n")[0]?.trim() || null;
}

function FleetDuration({ row }: { readonly row: ExowattFleetRow }) {
  const ref = useRef<HTMLSpanElement>(null);
  const live = isFleetStatusLive(row.status);
  const startedAtMs = row.startedAt ? Date.parse(row.startedAt) : Number.NaN;
  useEffect(() => {
    if (!live || Number.isNaN(startedAtMs)) return;
    const el = ref.current;
    if (!el) return;
    const write = () => {
      el.textContent = formatFleetDuration(Date.now() - startedAtMs);
    };
    write();
    return subscribeTick(write);
  }, [live, startedAtMs]);
  return (
    <span ref={ref} className="shrink-0" aria-label="Duration">
      {row.durationMs === null ? "—" : formatFleetDuration(row.durationMs)}
    </span>
  );
}

const FleetRowView = memo(function FleetRowView({
  row,
  now,
  grouped,
  onJump,
}: {
  readonly row: ExowattFleetRow;
  readonly now: number;
  readonly grouped: boolean;
  readonly onJump: (ref: ScopedThreadRef) => void;
}) {
  const statusLabel = EXOWATT_FLEET_STATUS_LABELS[row.status];
  const modelLabel = formatSubagentModelLabel(row.agent.model, row.agent.effort);
  const role =
    row.agent.role?.trim().toLocaleLowerCase() === row.agent.title.trim().toLocaleLowerCase()
      ? null
      : row.agent.role?.trim() || null;
  const detail = agentActivityText(row.agent);
  const metadata = [row.harnessLabel, modelLabel].filter((v): v is string => Boolean(v));

  return (
    <button
      type="button"
      onClick={() => onJump(row.threadRef)}
      data-fleet-status={row.status}
      aria-label={`Open ${row.agent.title} in ${row.threadTitle}`}
      className={cn(
        "group grid w-full grid-cols-[1.25rem_minmax(0,1fr)_auto] grid-rows-[1.25rem_1.125rem_1rem] items-center gap-x-3 rounded-md px-2 py-1.5 text-left",
        "hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:outline-none",
        grouped && "ps-8",
      )}
    >
      <ExowattIconStatusIndicator
        status={fleetStatusToLight(row.status)}
        label={statusLabel}
        className="col-start-1 row-start-1"
      >
        <SubagentIcon name={row.agent.icon} className="size-4 text-muted-foreground" />
      </ExowattIconStatusIndicator>

      <span className="col-start-2 row-start-1 flex min-w-0 items-baseline gap-2">
        <span className="min-w-0 truncate text-sm font-medium">{row.agent.title}</span>
        {role ? (
          <span className="shrink-0 truncate rounded bg-muted px-1 py-px text-[.65rem] font-medium uppercase tracking-wide text-muted-foreground">
            {role}
          </span>
        ) : null}
        {!grouped ? (
          <span className="hidden min-w-0 truncate text-xs text-muted-foreground sm:inline">
            {row.threadTitle}
            <span className="opacity-70"> · {row.projectTitle}</span>
          </span>
        ) : null}
      </span>

      <span className="col-start-3 row-start-1 flex items-center gap-3 text-xs text-muted-foreground tabular-nums">
        <span className="hidden sm:inline">{formatRelative(row.lastActivityAt, now)}</span>
        <ArrowUpRightIcon className="size-3.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
      </span>

      <span
        className={cn(
          "col-start-2 col-end-4 row-start-2 block truncate text-xs",
          row.status === "failed" ? "text-destructive-foreground" : "text-muted-foreground",
        )}
      >
        {detail ?? statusLabel}
      </span>

      <span className="col-start-2 col-end-4 row-start-3 flex min-w-0 items-center gap-2 font-mono text-[.7rem] tabular-nums text-muted-foreground/70">
        <span className="truncate">{metadata.join(" · ")}</span>
        {row.startedAt ? (
          <>
            <span aria-hidden>·</span>
            <span className="shrink-0">started {formatClock(row.startedAt, now)}</span>
          </>
        ) : null}
        <span aria-hidden>·</span>
        <FleetDuration row={row} />
      </span>
    </button>
  );
});

function FleetGroupHeader({
  group,
  now,
  onJump,
}: {
  readonly group: ExowattFleetThreadGroup;
  readonly now: number;
  readonly onJump: (ref: ScopedThreadRef) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onJump(group.threadRef)}
      className="group flex w-full items-center gap-2 rounded-md px-2 pb-1 pt-3 text-left hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:outline-none"
      aria-label={`Open thread ${group.threadTitle}`}
    >
      <LayersIcon className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate text-xs font-medium text-foreground">
        {group.threadTitle}
      </span>
      <span className="min-w-0 truncate text-xs text-muted-foreground">{group.projectTitle}</span>
      <span className="ms-auto flex shrink-0 items-center gap-2 text-[.7rem] text-muted-foreground tabular-nums">
        {group.liveCount > 0 ? <span className="text-blue-500">{group.liveCount} live</span> : null}
        <span>
          {group.rows.length} {group.rows.length === 1 ? "agent" : "agents"}
        </span>
        <span className="hidden sm:inline">{formatRelative(group.lastActivityAt, now)}</span>
      </span>
    </button>
  );
}

function SummaryStat({
  label,
  value,
  tone,
}: {
  readonly label: string;
  readonly value: number;
  readonly tone: "running" | "waiting" | "done" | "failed";
}) {
  const dot =
    tone === "running"
      ? "bg-blue-500 animate-status-pulse motion-reduce:animate-none"
      : tone === "waiting"
        ? "bg-amber-500"
        : tone === "failed"
          ? "bg-red-500"
          : "bg-emerald-500";
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-border/60 bg-card/40 px-3 py-2">
      <span className="flex items-center gap-1.5 text-[.7rem] uppercase tracking-wide text-muted-foreground">
        <span aria-hidden className={cn("size-1.5 rounded-full", value > 0 ? dot : "bg-muted")} />
        {label}
      </span>
      <span className="text-xl font-semibold tabular-nums text-foreground">{value}</span>
    </div>
  );
}

function EmptyState({
  filtered,
  onClear,
}: {
  readonly filtered: boolean;
  readonly onClear: () => void;
}) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-16 text-center">
      <BotIcon className="size-6 text-muted-foreground/60" />
      <p className="text-sm font-medium text-foreground">
        {filtered ? "No agents match these filters" : "No agents yet"}
      </p>
      <p className="max-w-sm text-xs text-muted-foreground">
        {filtered
          ? "Try widening the status, project, or harness filter."
          : "Subagents spawned from any thread show up here while they run and for a day after they finish."}
      </p>
      {filtered ? (
        <Button variant="ghost-muted" size="xs" onClick={onClear} className="mt-1">
          <XIcon /> Clear filters
        </Button>
      ) : null}
    </div>
  );
}

export function ExowattAgentsFleetPage() {
  const navigate = useNavigate();
  const sources = useExowattAgentFleetSources();
  const projects = useProjects();
  const nowMinute = useNowMinute();
  // Minute-granular clock: relative labels and "today" only need to move that often.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const now = useMemo(() => Date.now(), [nowMinute]);

  const sections = useExowattAgentsSections();
  const fleetCollapsed = sections.isCollapsed("p3-agents");
  const [filters, setFilters] = useState<ExowattFleetFilters>(EXOWATT_FLEET_DEFAULT_FILTERS);
  const [sort, setSort] = useState<ExowattFleetSort>("activity");
  const [grouped, setGrouped] = useState(true);

  const rows = useMemo(() => buildFleetRows({ sources, projects, now }), [sources, projects, now]);
  const summary = useMemo(() => summarizeFleet(rows, now), [rows, now]);
  const projectOptions = useMemo(() => fleetProjectOptions(rows), [rows]);
  const harnessOptions = useMemo(() => fleetHarnessOptions(rows), [rows]);
  const visibleRows = useMemo(
    () => sortFleetRows(filterFleetRows(rows, filters), sort),
    [rows, filters, sort],
  );
  const items = useMemo<ReadonlyArray<FleetListItem>>(() => {
    if (!grouped) {
      return visibleRows.map((row) => ({ kind: "row", id: row.key, row }));
    }
    const out: FleetListItem[] = [];
    for (const group of groupFleetRowsByThread(visibleRows)) {
      out.push({ kind: "group", id: `group:${group.key}`, group });
      for (const row of group.rows) out.push({ kind: "row", id: row.key, row });
    }
    return out;
  }, [grouped, visibleRows]);

  const filtersActive =
    filters.status !== "all" || filters.project !== "all" || filters.harness !== "all";
  const clearFilters = useCallback(() => setFilters(EXOWATT_FLEET_DEFAULT_FILTERS), []);

  const jumpToThread = useCallback(
    (ref: ScopedThreadRef) => {
      useRightPanelStore.getState().open(ref, "agents");
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: ref.environmentId, threadId: ref.threadId },
      });
    },
    [navigate],
  );

  const renderItem = useCallback(
    ({ item }: LegendListRenderItemProps<FleetListItem>) => (
      <div className="mx-auto w-full max-w-5xl px-3 sm:px-4">
        {item.kind === "group" ? (
          <FleetGroupHeader group={item.group} now={now} onJump={jumpToThread} />
        ) : (
          <FleetRowView row={item.row} now={now} grouped={grouped} onJump={jumpToThread} />
        )}
      </div>
    ),
    [grouped, jumpToThread, now],
  );

  const topbarContent = (
    <div className="flex w-full min-w-0 items-center gap-3">
      <WorkspaceBreadcrumb ariaLabel="Agents breadcrumb" className="min-w-0">
        <WorkspaceBreadcrumbItem current>
          <h1>Agents</h1>
        </WorkspaceBreadcrumbItem>
      </WorkspaceBreadcrumb>
      <span className="ms-auto truncate text-xs text-muted-foreground tabular-nums">
        {summary.total} {summary.total === 1 ? "agent" : "agents"} · {summary.threads}{" "}
        {summary.threads === 1 ? "thread" : "threads"}
      </span>
    </div>
  );

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none bg-background text-foreground isolate">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground">
        <WorkspacePageHeader electron={isElectron}>{topbarContent}</WorkspacePageHeader>

        {/* Exowatt: stacked sections. feads Agentwatch, then My board, then P3's
            own fleet list (unchanged inside). Each folds and remembers it. */}
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-1 px-3 pt-3 sm:px-4">
          <ExowattAgentwatchPanel
            collapsed={sections.isCollapsed("agentwatch")}
            onToggle={sections.toggle}
          />
          <ExowattMyBoardPanel
            collapsed={sections.isCollapsed("my-board")}
            onToggle={sections.toggle}
          />
          <ExowattAgentsSectionHeader
            id="p3-agents"
            title="P3 agents"
            aside={`${summary.total} ${summary.total === 1 ? "agent" : "agents"} · ${summary.threads} ${summary.threads === 1 ? "thread" : "threads"}`}
            collapsed={fleetCollapsed}
            onToggle={sections.toggle}
          />
        </div>

        {fleetCollapsed ? null : (
          <div
            id="exowatt-agents-section-p3-agents"
            className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-5 pt-2 sm:px-6"
          >
            <section aria-label="Fleet summary" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <SummaryStat label="Running" value={summary.running} tone="running" />
              <SummaryStat label="Waiting" value={summary.waiting} tone="waiting" />
              <SummaryStat label="Done today" value={summary.doneToday} tone="done" />
              <SummaryStat label="Errors today" value={summary.failedToday} tone="failed" />
            </section>

            <div className="flex flex-wrap items-center gap-2">
              <ToggleGroup
                aria-label="Filter by status"
                variant="segmented"
                value={[filters.status]}
                onValueChange={(next) => {
                  const value = next[0];
                  if (typeof value === "string" && STATUS_FILTERS.some((o) => o.value === value)) {
                    setFilters((f) => ({ ...f, status: value as ExowattFleetStatusFilter }));
                  }
                }}
              >
                {STATUS_FILTERS.map((option) => (
                  <GroupToggle key={option.value} value={option.value}>
                    {option.label}
                  </GroupToggle>
                ))}
              </ToggleGroup>

              <Select
                value={filters.project}
                onValueChange={(value) => {
                  if (typeof value === "string") setFilters((f) => ({ ...f, project: value }));
                }}
              >
                <SelectTrigger
                  aria-label="Filter by project"
                  size="compact"
                  variant="ghost"
                  className="w-auto min-w-0 max-w-48"
                >
                  <SelectValue>
                    {filters.project === "all"
                      ? "All projects"
                      : (projectOptions.find((o) => o.value === filters.project)?.label ??
                        "Project")}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup alignItemWithTrigger={false}>
                  <SelectItem value="all">All projects</SelectItem>
                  {projectOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>

              <Select
                value={filters.harness}
                onValueChange={(value) => {
                  if (typeof value === "string") setFilters((f) => ({ ...f, harness: value }));
                }}
              >
                <SelectTrigger
                  aria-label="Filter by harness"
                  size="compact"
                  variant="ghost"
                  className="w-auto min-w-0 max-w-48"
                >
                  <SelectValue>
                    {filters.harness === "all"
                      ? "All harnesses"
                      : (harnessOptions.find((o) => o.value === filters.harness)?.label ??
                        "Harness")}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup alignItemWithTrigger={false}>
                  <SelectItem value="all">All harnesses</SelectItem>
                  {harnessOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>

              <div className="ms-auto flex items-center gap-1">
                <Select
                  value={sort}
                  onValueChange={(value) => {
                    if (value === "activity" || value === "status") setSort(value);
                  }}
                >
                  <SelectTrigger
                    aria-label="Sort agents"
                    size="compact"
                    variant="ghost"
                    className="w-auto min-w-0"
                  >
                    <SelectValue>
                      Sort: {SORT_OPTIONS.find((o) => o.value === sort)?.label}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    {SORT_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                <Toggle
                  aria-label="Group by thread"
                  pressed={grouped}
                  onPressedChange={setGrouped}
                  variant="outline"
                  size="sm"
                  className="gap-1.5 text-xs"
                >
                  <LayersIcon className="size-3.5" />
                  <span className="hidden sm:inline">Group by thread</span>
                </Toggle>
              </div>
            </div>
          </div>
        )}

        {fleetCollapsed ? (
          <div className="min-h-0 flex-1" />
        ) : (
          <div className="min-h-0 flex-1 pt-2">
            {items.length === 0 ? (
              <EmptyState filtered={filtersActive && rows.length > 0} onClear={clearFilters} />
            ) : (
              <LegendList<FleetListItem>
                data={items}
                keyExtractor={keyExtractor}
                getItemType={getItemType}
                renderItem={renderItem}
                estimatedItemSize={64}
                className="h-full min-h-0 overflow-x-hidden overscroll-y-contain"
                ListFooterComponent={LIST_FOOTER}
              />
            )}
          </div>
        )}
      </div>
    </SidebarInset>
  );
}

const LIST_FOOTER = <div aria-hidden className="h-10" />;

function keyExtractor(item: FleetListItem) {
  return item.id;
}

function getItemType(item: FleetListItem) {
  return item.kind;
}
