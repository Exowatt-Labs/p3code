import type {
  ExowattFeadsAgentwatchAgent,
  ExowattFeadsAgentwatchSnapshot,
  ExowattFeadsStatus,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  agentLight,
  buildAgentwatchLane,
  buildAgentwatchView,
  formatAgentwatchRelative,
  formatIdleFooter,
  formatSessionsLabel,
  isAgentActive,
  sortAgentwatchLanes,
} from "./exowattFeadsAgentwatch.logic";

const NOW = Date.parse("2026-09-04T20:00:00.000Z");
const ago = (ms: number) => NOW - ms;

const status = (overrides: Partial<ExowattFeadsStatus> = {}): ExowattFeadsStatus => ({
  configured: true,
  baseUrl: "https://feads.apps.exowatt.com",
  actor: "collin-cursor-exowatt2",
  defaultBoard: null,
  lastPollAt: new Date(NOW).toISOString(),
  lastError: null,
  tokenSource: "settings",
  ...overrides,
});

const agent = (overrides: Partial<ExowattFeadsAgentwatchAgent> & { actor: string }) => ({
  displayName: overrides.actor,
  kind: "agent" as const,
  registered: true,
  itemCount: 0,
  latestActivity: null,
  lastSeen: null,
  flare: null,
  issues: [],
  runtimeSessions: [],
  ...overrides,
});

const snapshot = (
  agents: ReadonlyArray<ExowattFeadsAgentwatchAgent>,
  overrides: Partial<ExowattFeadsAgentwatchSnapshot> = {},
): ExowattFeadsAgentwatchSnapshot => ({
  available: true,
  fetchedAt: new Date(NOW - 5_000).toISOString(),
  error: null,
  actor: "collin-cursor-exowatt2",
  data: {
    generatedAt: ago(12_000),
    stats: {
      activeAgents: 2,
      registeredAgents: 13,
      activeIssues: 3,
      sharedDiscussions: 1,
    },
    agents,
    discussions: [],
  },
  ...overrides,
});

describe("formatAgentwatchRelative", () => {
  it("rounds to the unit a person would say", () => {
    expect(formatAgentwatchRelative(ago(10_000), NOW)).toBe("just now");
    expect(formatAgentwatchRelative(ago(90_000), NOW)).toBe("2m ago");
    expect(formatAgentwatchRelative(ago(59 * 60_000), NOW)).toBe("59m ago");
    expect(formatAgentwatchRelative(ago(5 * 3_600_000), NOW)).toBe("5h ago");
    expect(formatAgentwatchRelative(ago(3 * 86_400_000), NOW)).toBe("3d ago");
    expect(formatAgentwatchRelative(null, NOW)).toBeNull();
    // Clock skew: a timestamp in the future reads as now, never negative.
    expect(formatAgentwatchRelative(NOW + 60_000, NOW)).toBe("just now");
  });
});

describe("isAgentActive / agentLight", () => {
  it("holding beads is active even when quiet", () => {
    const holder = agent({
      actor: "a",
      lastSeen: ago(6 * 3_600_000),
      issues: [{ id: "forca-1", boardId: "forca", title: "x", status: "in_progress" }],
    });
    expect(isAgentActive(holder, NOW)).toBe(true);
    expect(agentLight(holder, NOW)).toBe("idle");
  });

  it("seen recently is active and lights up within two minutes", () => {
    expect(isAgentActive(agent({ actor: "a", lastSeen: ago(20 * 60_000) }), NOW)).toBe(true);
    expect(agentLight(agent({ actor: "a", lastSeen: ago(60_000) }), NOW)).toBe("running");
    expect(agentLight(agent({ actor: "a", lastSeen: ago(3 * 60_000) }), NOW)).toBe("idle");
  });

  it("a live runtime session counts even without a last_seen on the actor", () => {
    const withSession = agent({
      actor: "a",
      runtimeSessions: [
        { sessionId: "s", runtimeId: "p3", lastSeen: ago(30_000), subagentCount: 2 },
      ],
    });
    expect(isAgentActive(withSession, NOW)).toBe(true);
    expect(agentLight(withSession, NOW)).toBe("running");
  });

  it("quiet for longer than the window with nothing held is idle", () => {
    expect(isAgentActive(agent({ actor: "a", lastSeen: ago(31 * 60_000) }), NOW)).toBe(false);
    expect(isAgentActive(agent({ actor: "a" }), NOW)).toBe(false);
  });
});

describe("formatSessionsLabel", () => {
  it("describes one session as main + subagents and several as a count", () => {
    expect(formatSessionsLabel(agent({ actor: "a" }))).toBeNull();
    expect(
      formatSessionsLabel(
        agent({
          actor: "a",
          runtimeSessions: [{ sessionId: "s", runtimeId: "p3", lastSeen: null, subagentCount: 0 }],
        }),
      ),
    ).toBe("main");
    expect(
      formatSessionsLabel(
        agent({
          actor: "a",
          runtimeSessions: [{ sessionId: "s", runtimeId: "p3", lastSeen: null, subagentCount: 1 }],
        }),
      ),
    ).toBe("main + 1 subagent");
    expect(
      formatSessionsLabel(
        agent({
          actor: "a",
          runtimeSessions: [
            { sessionId: "s1", runtimeId: "p3", lastSeen: null, subagentCount: 3 },
            { sessionId: "s2", runtimeId: "phi", lastSeen: null, subagentCount: 2 },
          ],
        }),
      ),
    ).toBe("2 sessions · 5 subagents");
  });
});

describe("buildAgentwatchLane", () => {
  it("labels beads as board · title and links to the dashboard", () => {
    const lane = buildAgentwatchLane(
      agent({
        actor: "collin-cursor-exowatt2",
        displayName: "  Collin (Cursor) ",
        kind: "human",
        flare: "  shipping P3  ",
        lastSeen: ago(30_000),
        issues: [
          { id: "forca-8v0", boardId: "forca", title: "P1 card", status: "in_progress" },
          { id: "loose", boardId: "", title: "No board", status: "open" },
        ],
      }),
      NOW,
      "https://feads.apps.exowatt.com/",
    );
    expect(lane.displayName).toBe("Collin (Cursor)");
    expect(lane.flare).toBe("shipping P3");
    expect(lane.lastSeenLabel).toBe("just now");
    expect(lane.beads.map((bead) => bead.label)).toEqual(["forca · P1 card", "No board"]);
    expect(lane.beads[0]?.url).toBe("https://feads.apps.exowatt.com/#/issues?issue=forca-8v0");
  });

  it("falls back to the actor id when the display name is blank", () => {
    expect(
      buildAgentwatchLane(agent({ actor: "x", displayName: " " }), NOW, "https://f").displayName,
    ).toBe("x");
  });
});

describe("sortAgentwatchLanes", () => {
  it("puts the most recently active first and names ties", () => {
    const lanes = [
      buildAgentwatchLane(
        agent({ actor: "b", displayName: "Bee", lastSeen: ago(60_000) }),
        NOW,
        "https://f",
      ),
      buildAgentwatchLane(
        agent({ actor: "a", displayName: "Ay", lastSeen: ago(60_000) }),
        NOW,
        "https://f",
      ),
      buildAgentwatchLane(
        agent({ actor: "c", displayName: "Cee", lastSeen: ago(10_000) }),
        NOW,
        "https://f",
      ),
      buildAgentwatchLane(agent({ actor: "d", displayName: "Dee" }), NOW, "https://f"),
    ];
    expect(sortAgentwatchLanes(lanes).map((lane) => lane.actor)).toEqual(["c", "a", "b", "d"]);
  });
});

describe("formatIdleFooter", () => {
  it("folds idle actors into one quiet line", () => {
    expect(formatIdleFooter({ idleRegistered: 0, idleUnregistered: 0 })).toBeNull();
    expect(formatIdleFooter({ idleRegistered: 11, idleUnregistered: 0 })).toBe(
      "11 more registered, idle",
    );
    expect(formatIdleFooter({ idleRegistered: 11, idleUnregistered: 2 })).toBe(
      "11 more registered, idle · 2 unregistered",
    );
    expect(formatIdleFooter({ idleRegistered: 0, idleUnregistered: 2 })).toBe("2 unregistered");
  });
});

describe("buildAgentwatchView", () => {
  it("is unconfigured without a token, whatever the snapshot says", () => {
    expect(buildAgentwatchView({ status: null, snapshot: snapshot([]), now: NOW }).state).toBe(
      "unconfigured",
    );
    expect(
      buildAgentwatchView({
        status: status({ configured: false, tokenSource: "none" }),
        snapshot: snapshot([]),
        now: NOW,
      }).state,
    ).toBe("unconfigured");
  });

  it("is unavailable when feads has not opened the door", () => {
    const view = buildAgentwatchView({
      status: status(),
      snapshot: snapshot([], { available: false, data: null }),
      now: NOW,
    });
    expect(view.state).toBe("unavailable");
    expect(view.lanes).toEqual([]);
  });

  it("waits before the first poll and shows the error it is waiting on", () => {
    expect(buildAgentwatchView({ status: status(), snapshot: null, now: NOW })).toMatchObject({
      state: "waiting",
      error: null,
    });
    expect(
      buildAgentwatchView({
        status: status(),
        snapshot: snapshot([], { data: null, fetchedAt: null, error: "http_503" }),
        now: NOW,
      }),
    ).toMatchObject({ state: "waiting", error: "http_503" });
    // No snapshot yet but the status already knows the token is refused.
    expect(
      buildAgentwatchView({
        status: status({ lastError: "not_identified" }),
        snapshot: null,
        now: NOW,
      }),
    ).toMatchObject({ state: "waiting", error: "not_identified" });
  });

  it("splits actors into lanes and the idle footer, with stats and freshness", () => {
    const view = buildAgentwatchView({
      status: status(),
      snapshot: snapshot([
        agent({ actor: "idle-1" }),
        agent({ actor: "idle-2", lastSeen: ago(2 * 3_600_000) }),
        agent({ actor: "ghost", registered: false }),
        agent({
          actor: "tim-phi",
          lastSeen: ago(10 * 60_000),
          issues: [{ id: "forca-2qt", boardId: "forca", title: "gateway", status: "open" }],
        }),
        agent({ actor: "collin", kind: "human", lastSeen: ago(20_000) }),
      ]),
      now: NOW,
    });
    expect(view.state).toBe("ready");
    expect(view.lanes.map((lane) => lane.actor)).toEqual(["collin", "tim-phi"]);
    expect(view.lanes[0]?.light).toBe("running");
    expect(view.lanes[1]?.light).toBe("idle");
    expect(view.idleRegistered).toBe(2);
    expect(view.idleUnregistered).toBe(1);
    expect(view.stats).toEqual({ activeAgents: 2, activeIssues: 3, sharedDiscussions: 1 });
    expect(view.freshnessLabel).toBe("updated just now");
    expect(view.error).toBeNull();
  });

  it("keeps showing stale data with the error beside it", () => {
    const view = buildAgentwatchView({
      status: status(),
      snapshot: snapshot([agent({ actor: "a", lastSeen: ago(1_000) })], {
        error: "network: ECONNRESET",
      }),
      now: NOW,
    });
    expect(view.state).toBe("ready");
    expect(view.lanes).toHaveLength(1);
    expect(view.error).toBe("network: ECONNRESET");
  });

  it("uses fetchedAt for freshness when feads sends no generated_at", () => {
    const base = snapshot([]);
    const view = buildAgentwatchView({
      status: status(),
      snapshot: {
        ...base,
        fetchedAt: new Date(ago(5 * 60_000)).toISOString(),
        data: { ...base.data!, generatedAt: null },
      },
      now: NOW,
    });
    expect(view.freshnessLabel).toBe("updated 5m ago");
  });
});
