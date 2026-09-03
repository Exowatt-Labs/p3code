import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type {
  RuntimeSubagent,
  RuntimeSubagentStatus,
} from "@t3tools/client-runtime/state/subagentRuntime";
import { describe, expect, it } from "vite-plus/test";

import {
  buildFleetRows,
  EXOWATT_FLEET_DEFAULT_FILTERS,
  filterFleetRows,
  fleetHarnessOptions,
  fleetProjectOptions,
  fleetStatusToLight,
  formatFleetDuration,
  formatHarnessLabel,
  groupFleetRowsByThread,
  selectFleetTrackedThreads,
  sortFleetRows,
  summarizeFleet,
  toFleetStatus,
  type ExowattFleetThreadSource,
} from "./exowattAgentFleet.logic";

const NOW = Date.parse("2026-09-01T18:00:00.000Z");
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

function shell(overrides: {
  id: string;
  environmentId?: string;
  projectId?: string;
  title?: string;
  instanceId?: string;
  updatedAt?: string;
  archivedAt?: string | null;
  backgroundLiveness?: "working" | "monitoring" | null;
  turnState?: "running" | "completed" | null;
}): EnvironmentThreadShell {
  return {
    id: overrides.id,
    environmentId: overrides.environmentId ?? "env-1",
    projectId: overrides.projectId ?? "proj-1",
    title: overrides.title ?? `Thread ${overrides.id}`,
    updatedAt: overrides.updatedAt ?? iso(-60_000),
    archivedAt: overrides.archivedAt ?? null,
    backgroundLiveness: overrides.backgroundLiveness ?? null,
    latestTurn:
      overrides.turnState === undefined || overrides.turnState === null
        ? null
        : { state: overrides.turnState },
    modelSelection: { instanceId: overrides.instanceId ?? "phi" },
  } as unknown as EnvironmentThreadShell;
}

function agent(overrides: {
  id: string;
  status: RuntimeSubagentStatus;
  title?: string;
  kind?: RuntimeSubagent["kind"];
  parentAgentId?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  updatedAt?: string;
}): RuntimeSubagent {
  return {
    id: overrides.id,
    kind: overrides.kind ?? "subagent",
    icon: null,
    title: overrides.title ?? overrides.id,
    role: null,
    model: null,
    effort: null,
    status: overrides.status,
    activationCount: 1,
    usage: null,
    progress: null,
    lastToolName: null,
    result: null,
    error: null,
    outputFile: null,
    parentAgentId: overrides.parentAgentId ?? null,
    agentIndex: null,
    phaseIndex: null,
    phaseTitle: null,
    attempt: null,
    workflowName: null,
    phases: [],
    runHandles: null,
    monitorTargetThreadId: null,
    recentActivity: [],
    firstSeenAt: overrides.startedAt ?? iso(-120_000),
    startedAt: overrides.startedAt === undefined ? iso(-120_000) : overrides.startedAt,
    completedAt: overrides.completedAt ?? null,
    updatedAt: overrides.updatedAt ?? iso(-30_000),
  };
}

const PROJECTS = [
  { id: "proj-1", environmentId: "env-1", title: "Alpha" },
  { id: "proj-2", environmentId: "env-1", title: "Beta" },
] as unknown as ReadonlyArray<EnvironmentProject>;

describe("toFleetStatus", () => {
  it("collapses runtime statuses onto the status-light buckets", () => {
    expect(toFleetStatus("pending")).toBe("running");
    expect(toFleetStatus("running")).toBe("running");
    expect(toFleetStatus("waiting")).toBe("waiting");
    expect(toFleetStatus("idle")).toBe("idle");
    expect(toFleetStatus("completed")).toBe("completed");
    expect(toFleetStatus("failed")).toBe("failed");
    expect(toFleetStatus("cancelled")).toBe("cancelled");
    expect(toFleetStatus("interrupted")).toBe("cancelled");
  });
});

describe("fleetStatusToLight", () => {
  it("maps fleet statuses onto the shared status-light states", () => {
    expect(fleetStatusToLight("running")).toBe("running");
    expect(fleetStatusToLight("completed")).toBe("completed");
    expect(fleetStatusToLight("failed")).toBe("failed");
    expect(fleetStatusToLight("cancelled")).toBe("cancelled");
    expect(fleetStatusToLight("waiting")).toBe("idle");
    expect(fleetStatusToLight("idle")).toBe("idle");
  });
});

describe("selectFleetTrackedThreads", () => {
  it("keeps live threads first, then recent settled ones, and drops archived + stale", () => {
    const shells = [
      shell({ id: "stale", updatedAt: iso(-3 * 24 * 60 * 60 * 1000) }),
      shell({ id: "recent", updatedAt: iso(-60 * 60 * 1000) }),
      shell({ id: "archived", archivedAt: iso(-1000), backgroundLiveness: "working" }),
      shell({ id: "live-old", updatedAt: iso(-5 * 24 * 60 * 60 * 1000), turnState: "running" }),
      shell({ id: "live-bg", updatedAt: iso(-10_000), backgroundLiveness: "working" }),
    ];
    const tracked = selectFleetTrackedThreads(shells, NOW).map((s) => s.id);
    expect(tracked).toEqual(["live-bg", "live-old", "recent"]);
  });

  it("never drops live threads when capping", () => {
    const shells = [
      ...Array.from({ length: 5 }, (_, i) =>
        shell({ id: `settled-${i}`, updatedAt: iso(-(i + 1) * 1000) }),
      ),
      shell({ id: "live", updatedAt: iso(-60 * 60 * 1000), turnState: "running" }),
    ];
    const tracked = selectFleetTrackedThreads(shells, NOW, { limit: 2 }).map((s) => s.id);
    expect(tracked).toEqual(["live", "settled-0"]);
  });
});

describe("buildFleetRows", () => {
  it("flattens agents across threads with thread, project, and harness context", () => {
    const sources: ExowattFleetThreadSource[] = [
      {
        shell: shell({ id: "t1", title: "Fix login", instanceId: "phi" }),
        agents: [agent({ id: "a1", status: "running" })],
      },
      {
        shell: shell({ id: "t2", title: "Docs", projectId: "proj-2", instanceId: "claude_code" }),
        agents: [agent({ id: "a2", status: "completed", completedAt: iso(-10_000) })],
      },
    ];
    const rows = buildFleetRows({ sources, projects: PROJECTS, now: NOW });
    expect(rows.map((r) => [r.key, r.threadTitle, r.projectTitle, r.harnessLabel])).toEqual([
      ["env-1:t1:a1", "Fix login", "Alpha", "Phi"],
      ["env-1:t2:a2", "Docs", "Beta", "Claude Code"],
    ]);
    expect(rows[0]!.durationMs).toBe(120_000);
    expect(rows[1]!.durationMs).toBe(110_000);
  });

  it("drops workflow containers but keeps their member agents", () => {
    const sources: ExowattFleetThreadSource[] = [
      {
        shell: shell({ id: "t1" }),
        agents: [
          agent({ id: "wf", kind: "workflow", status: "running" }),
          agent({ id: "m1", kind: "workflow_agent", status: "running", parentAgentId: "wf" }),
          agent({ id: "solo-wf", kind: "workflow", status: "completed" }),
        ],
      },
    ];
    const rows = buildFleetRows({ sources, projects: PROJECTS, now: NOW });
    expect(rows.map((r) => r.agent.id)).toEqual(["m1", "solo-wf"]);
  });

  it("falls back when the project is unknown and the agent never started", () => {
    const rows = buildFleetRows({
      sources: [
        {
          shell: shell({ id: "t1", projectId: "missing" }),
          agents: [agent({ id: "a", status: "pending", startedAt: null })],
        },
      ],
      projects: PROJECTS,
      now: NOW,
    });
    expect(rows[0]!.projectTitle).toBe("Unknown project");
    expect(rows[0]!.durationMs).toBeNull();
  });
});

function fixtureRows() {
  const sources: ExowattFleetThreadSource[] = [
    {
      shell: shell({ id: "t1", title: "One", instanceId: "phi" }),
      agents: [
        agent({ id: "run", status: "running", updatedAt: iso(-5_000) }),
        agent({ id: "wait", status: "waiting", updatedAt: iso(-50_000) }),
        agent({
          id: "done-today",
          status: "completed",
          completedAt: iso(-60_000),
          updatedAt: iso(-60_000),
        }),
      ],
    },
    {
      shell: shell({ id: "t2", title: "Two", projectId: "proj-2", instanceId: "claude_code" }),
      agents: [
        agent({
          id: "failed-today",
          status: "failed",
          completedAt: iso(-20_000),
          updatedAt: iso(-20_000),
        }),
        agent({
          id: "done-yesterday",
          status: "completed",
          completedAt: iso(-2 * 24 * 60 * 60 * 1000),
          updatedAt: iso(-2 * 24 * 60 * 60 * 1000),
        }),
        agent({ id: "idle", status: "idle", updatedAt: iso(-1_000) }),
      ],
    },
  ];
  return buildFleetRows({ sources, projects: PROJECTS, now: NOW });
}

describe("filterFleetRows", () => {
  it("filters by live, exact status, project, and harness", () => {
    const rows = fixtureRows();
    const ids = (filtered: ReturnType<typeof filterFleetRows>) =>
      filtered.map((r) => r.agent.id).sort();
    expect(ids(filterFleetRows(rows, EXOWATT_FLEET_DEFAULT_FILTERS))).toHaveLength(6);
    expect(
      ids(filterFleetRows(rows, { ...EXOWATT_FLEET_DEFAULT_FILTERS, status: "live" })),
    ).toEqual(["run", "wait"]);
    expect(
      ids(filterFleetRows(rows, { ...EXOWATT_FLEET_DEFAULT_FILTERS, status: "completed" })),
    ).toEqual(["done-today", "done-yesterday"]);
    expect(
      ids(filterFleetRows(rows, { ...EXOWATT_FLEET_DEFAULT_FILTERS, project: "env-1:proj-2" })),
    ).toEqual(["done-yesterday", "failed-today", "idle"]);
    expect(
      ids(
        filterFleetRows(rows, {
          status: "completed",
          project: "env-1:proj-1",
          harness: "phi",
        }),
      ),
    ).toEqual(["done-today"]);
    expect(
      ids(filterFleetRows(rows, { ...EXOWATT_FLEET_DEFAULT_FILTERS, harness: "nope" })),
    ).toEqual([]);
  });
});

describe("sortFleetRows", () => {
  it("sorts by newest activity", () => {
    const sorted = sortFleetRows(fixtureRows(), "activity").map((r) => r.agent.id);
    expect(sorted).toEqual(["idle", "run", "failed-today", "wait", "done-today", "done-yesterday"]);
  });

  it("ranks live work first under the status sort, then by activity", () => {
    const sorted = sortFleetRows(fixtureRows(), "status").map((r) => r.agent.id);
    expect(sorted).toEqual(["run", "wait", "idle", "failed-today", "done-today", "done-yesterday"]);
  });

  it("does not mutate its input", () => {
    const rows = fixtureRows();
    const before = rows.map((r) => r.key);
    sortFleetRows(rows, "status");
    expect(rows.map((r) => r.key)).toEqual(before);
  });
});

describe("groupFleetRowsByThread", () => {
  it("groups in first-appearance order with live counts and latest activity", () => {
    const groups = groupFleetRowsByThread(sortFleetRows(fixtureRows(), "activity"));
    expect(groups.map((g) => [g.threadTitle, g.rows.length, g.liveCount])).toEqual([
      ["Two", 3, 0],
      ["One", 3, 2],
    ]);
    expect(groups[0]!.lastActivityAt).toBe(iso(-1_000));
    expect(groups[1]!.lastActivityAt).toBe(iso(-5_000));
    expect(groups[1]!.threadRef).toEqual({ environmentId: "env-1", threadId: "t1" });
  });

  it("returns no groups for no rows", () => {
    expect(groupFleetRowsByThread([])).toEqual([]);
  });
});

describe("summarizeFleet", () => {
  it("counts live buckets and only today's completions", () => {
    expect(summarizeFleet(fixtureRows(), NOW)).toEqual({
      running: 1,
      waiting: 1,
      doneToday: 1,
      failedToday: 1,
      total: 6,
      threads: 2,
    });
  });
});

describe("filter options", () => {
  it("lists distinct harnesses and projects alphabetically", () => {
    const rows = fixtureRows();
    expect(fleetHarnessOptions(rows)).toEqual([
      { value: "claude_code", label: "Claude Code" },
      { value: "phi", label: "Phi" },
    ]);
    expect(fleetProjectOptions(rows)).toEqual([
      { value: "env-1:proj-1", label: "Alpha" },
      { value: "env-1:proj-2", label: "Beta" },
    ]);
  });
});

describe("formatting", () => {
  it("formats harness ids as labels", () => {
    expect(formatHarnessLabel("phi")).toBe("Phi");
    expect(formatHarnessLabel("claude_openrouter")).toBe("Claude Openrouter");
    expect(formatHarnessLabel("codexCli")).toBe("Codex Cli");
  });

  it("formats durations at seconds, minutes, and hours", () => {
    expect(formatFleetDuration(42_000)).toBe("42s");
    expect(formatFleetDuration(185_000)).toBe("3m 05s");
    expect(formatFleetDuration(4_320_000)).toBe("1h 12m");
    expect(formatFleetDuration(-5)).toBe("0s");
  });
});
