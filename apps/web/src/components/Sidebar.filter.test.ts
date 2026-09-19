import { describe, expect, it } from "vite-plus/test";

import {
  EXOWATT_SIDEBAR_FILTER_DEFAULTS,
  countActiveExowattSidebarFilters,
  exowattSidebarFilterWindowMs,
  exowattSidebarThreadNeedsUser,
  filterExowattSidebarProjects,
  filterExowattSidebarThreads,
  isExowattSidebarFilterActive,
  resolveExowattSidebarActivityTimestamp,
  threadPassesExowattSidebarFilter,
  type ExowattSidebarFilterState,
  type ExowattSidebarFilterThread,
} from "./Sidebar.filter";

const NOW = Date.parse("2026-03-09T12:00:00.000Z");
const HOUR_MS = 60 * 60 * 1000;

function makeThread(
  overrides: Partial<ExowattSidebarFilterThread> = {},
): ExowattSidebarFilterThread {
  return {
    environmentId: "local" as never,
    createdAt: "2026-03-09T11:00:00.000Z",
    updatedAt: "2026-03-09T11:00:00.000Z",
    latestUserMessageAt: "2026-03-09T11:00:00.000Z",
    latestTurn: null,
    settledAt: null,
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "default",
    session: null,
    backgroundLiveness: null,
    ...overrides,
  } as ExowattSidebarFilterThread;
}

function filterState(
  overrides: Partial<ExowattSidebarFilterState> = {},
): ExowattSidebarFilterState {
  return { ...EXOWATT_SIDEBAR_FILTER_DEFAULTS, ...overrides };
}

function passes(
  thread: ExowattSidebarFilterThread,
  filter: ExowattSidebarFilterState,
  extra: { isCurrentThread?: boolean; isSettled?: boolean; primaryEnvironmentId?: string } = {},
): boolean {
  return threadPassesExowattSidebarFilter({
    thread,
    filter,
    nowMs: NOW,
    primaryEnvironmentId: extra.primaryEnvironmentId ?? "local",
    ...(extra.isCurrentThread === undefined ? {} : { isCurrentThread: extra.isCurrentThread }),
    ...(extra.isSettled === undefined ? {} : { isSettled: extra.isSettled }),
  });
}

describe("filter state helpers", () => {
  it("defaults to showing everything", () => {
    expect(EXOWATT_SIDEBAR_FILTER_DEFAULTS).toEqual({
      window: "all",
      thisDeviceOnly: false,
      needsMeOnly: false,
      hideSettled: false,
    });
    expect(isExowattSidebarFilterActive(EXOWATT_SIDEBAR_FILTER_DEFAULTS)).toBe(false);
    expect(countActiveExowattSidebarFilters(EXOWATT_SIDEBAR_FILTER_DEFAULTS)).toBe(0);
  });

  it("counts every non-default filter for the trigger badge", () => {
    expect(countActiveExowattSidebarFilters(filterState({ window: "24h" }))).toBe(1);
    expect(
      countActiveExowattSidebarFilters(
        filterState({ window: "7d", thisDeviceOnly: true, needsMeOnly: true, hideSettled: true }),
      ),
    ).toBe(4);
    expect(isExowattSidebarFilterActive(filterState({ hideSettled: true }))).toBe(true);
  });

  it("maps windows to durations", () => {
    expect(exowattSidebarFilterWindowMs("all")).toBeNull();
    expect(exowattSidebarFilterWindowMs("24h")).toBe(24 * HOUR_MS);
    expect(exowattSidebarFilterWindowMs("48h")).toBe(48 * HOUR_MS);
    expect(exowattSidebarFilterWindowMs("7d")).toBe(7 * 24 * HOUR_MS);
  });
});

describe("activity timestamp", () => {
  it("uses the latest user message when it is the newest signal", () => {
    expect(
      resolveExowattSidebarActivityTimestamp(
        makeThread({
          latestUserMessageAt: "2026-03-09T11:30:00.000Z",
          updatedAt: "2026-03-09T09:00:00.000Z",
        }),
      ),
    ).toBe(Date.parse("2026-03-09T11:30:00.000Z"));
  });

  it("widens to the latest turn so agent-side work counts as a touch", () => {
    expect(
      resolveExowattSidebarActivityTimestamp(
        makeThread({
          latestUserMessageAt: "2026-03-01T00:00:00.000Z",
          updatedAt: "2026-03-01T00:00:00.000Z",
          latestTurn: {
            turnId: "turn-1" as never,
            state: "completed",
            assistantMessageId: null,
            requestedAt: "2026-03-09T11:00:00.000Z",
            startedAt: "2026-03-09T11:00:00.000Z",
            completedAt: "2026-03-09T11:45:00.000Z",
          } as never,
        }),
      ),
    ).toBe(Date.parse("2026-03-09T11:45:00.000Z"));
  });

  it("falls back to updatedAt when there is no message or turn", () => {
    expect(
      resolveExowattSidebarActivityTimestamp(
        makeThread({ latestUserMessageAt: null, updatedAt: "2026-03-09T10:15:00.000Z" }),
      ),
    ).toBe(Date.parse("2026-03-09T10:15:00.000Z"));
  });
});

describe("time window", () => {
  const within24h = makeThread({
    latestUserMessageAt: "2026-03-08T13:00:00.000Z",
    updatedAt: "2026-03-08T13:00:00.000Z",
  });
  const within48h = makeThread({
    latestUserMessageAt: "2026-03-07T13:00:00.000Z",
    updatedAt: "2026-03-07T13:00:00.000Z",
  });
  const within7d = makeThread({
    latestUserMessageAt: "2026-03-04T13:00:00.000Z",
    updatedAt: "2026-03-04T13:00:00.000Z",
  });

  it("keeps everything on All time", () => {
    for (const thread of [within24h, within48h, within7d]) {
      expect(passes(thread, filterState({ window: "all" }))).toBe(true);
    }
  });

  it("applies the 24 hour window", () => {
    expect(passes(within24h, filterState({ window: "24h" }))).toBe(true);
    expect(passes(within48h, filterState({ window: "24h" }))).toBe(false);
  });

  it("applies the 48 hour window", () => {
    expect(passes(within48h, filterState({ window: "48h" }))).toBe(true);
    expect(passes(within7d, filterState({ window: "48h" }))).toBe(false);
  });

  it("applies the 7 day window", () => {
    expect(passes(within7d, filterState({ window: "7d" }))).toBe(true);
    expect(
      passes(
        makeThread({
          latestUserMessageAt: "2026-03-01T13:00:00.000Z",
          updatedAt: "2026-03-01T13:00:00.000Z",
        }),
        filterState({ window: "7d" }),
      ),
    ).toBe(false);
  });

  it("includes a thread touched exactly on the boundary and excludes one a millisecond older", () => {
    const onBoundary = makeThread({
      latestUserMessageAt: new Date(NOW - 24 * HOUR_MS).toISOString(),
      updatedAt: new Date(NOW - 24 * HOUR_MS).toISOString(),
    });
    const justOutside = makeThread({
      latestUserMessageAt: new Date(NOW - 24 * HOUR_MS - 1).toISOString(),
      updatedAt: new Date(NOW - 24 * HOUR_MS - 1).toISOString(),
    });
    expect(passes(onBoundary, filterState({ window: "24h" }))).toBe(true);
    expect(passes(justOutside, filterState({ window: "24h" }))).toBe(false);
  });

  it("drops threads with no parseable timestamp once the window narrows", () => {
    const undated = makeThread({
      latestUserMessageAt: null,
      createdAt: "not-a-date",
      updatedAt: "not-a-date",
    });
    expect(passes(undated, filterState({ window: "all" }))).toBe(true);
    expect(passes(undated, filterState({ window: "7d" }))).toBe(false);
  });
});

describe("this device only", () => {
  const remote = makeThread({ environmentId: "ssh-box" as never });

  it("hides threads from other environments", () => {
    expect(passes(remote, filterState({ thisDeviceOnly: true }))).toBe(false);
    expect(passes(makeThread(), filterState({ thisDeviceOnly: true }))).toBe(true);
  });

  it("does nothing while the primary environment is unknown", () => {
    expect(
      threadPassesExowattSidebarFilter({
        thread: remote,
        filter: filterState({ thisDeviceOnly: true }),
        nowMs: NOW,
        primaryEnvironmentId: null,
      }),
    ).toBe(true);
  });

  it("hides whole projects on other environments and keeps local ones", () => {
    const projects = [
      { environmentId: "local", id: "p1" },
      { environmentId: "ssh-box", id: "p2" },
    ];
    expect(
      filterExowattSidebarProjects(projects, {
        filter: filterState({ thisDeviceOnly: true }),
        primaryEnvironmentId: "local",
      }),
    ).toEqual([{ environmentId: "local", id: "p1" }]);
    expect(
      filterExowattSidebarProjects(projects, {
        filter: filterState(),
        primaryEnvironmentId: "local",
      }),
    ).toBe(projects);
    expect(
      filterExowattSidebarProjects(projects, {
        filter: filterState({ thisDeviceOnly: true }),
        primaryEnvironmentId: null,
      }),
    ).toBe(projects);
  });

  it("does not filter projects by the time window", () => {
    const projects = [{ environmentId: "local", id: "p1" }];
    expect(
      filterExowattSidebarProjects(projects, {
        filter: filterState({ window: "24h" }),
        primaryEnvironmentId: "local",
      }),
    ).toBe(projects);
  });
});

describe("needs me only", () => {
  it("keeps threads with pending approvals or pending user input", () => {
    expect(exowattSidebarThreadNeedsUser(makeThread({ hasPendingApprovals: true }))).toBe(true);
    expect(exowattSidebarThreadNeedsUser(makeThread({ hasPendingUserInput: true }))).toBe(true);
    expect(
      passes(makeThread({ hasPendingApprovals: true }), filterState({ needsMeOnly: true })),
    ).toBe(true);
  });

  it("keeps a thread with an actionable plan waiting on a decision", () => {
    const planReady = makeThread({
      interactionMode: "plan",
      hasActionableProposedPlan: true,
      latestTurn: {
        turnId: "turn-1" as never,
        state: "completed",
        assistantMessageId: null,
        requestedAt: "2026-03-09T11:00:00.000Z",
        startedAt: "2026-03-09T11:00:00.000Z",
        completedAt: "2026-03-09T11:05:00.000Z",
      } as never,
    });
    expect(exowattSidebarThreadNeedsUser(planReady)).toBe(true);
    expect(passes(planReady, filterState({ needsMeOnly: true }))).toBe(true);
  });

  it("hides idle and merely working threads", () => {
    expect(exowattSidebarThreadNeedsUser(makeThread())).toBe(false);
    expect(passes(makeThread(), filterState({ needsMeOnly: true }))).toBe(false);
    expect(
      passes(
        makeThread({ backgroundLiveness: "working" as never }),
        filterState({ needsMeOnly: true }),
      ),
    ).toBe(false);
  });
});

describe("hide settled", () => {
  it("hides rows flagged as settled and leaves other shelves alone", () => {
    expect(passes(makeThread(), filterState({ hideSettled: true }), { isSettled: true })).toBe(
      false,
    );
    expect(passes(makeThread(), filterState({ hideSettled: true }), { isSettled: false })).toBe(
      true,
    );
  });

  it("does not hide settled rows when the toggle is off", () => {
    expect(passes(makeThread(), filterState(), { isSettled: true })).toBe(true);
  });
});

describe("the currently open thread is never hidden", () => {
  const stale = makeThread({
    environmentId: "ssh-box" as never,
    latestUserMessageAt: "2025-01-01T00:00:00.000Z",
    updatedAt: "2025-01-01T00:00:00.000Z",
  });

  it("survives every filter at once, including a pinned settled remote row", () => {
    const everything = filterState({
      window: "24h",
      thisDeviceOnly: true,
      needsMeOnly: true,
      hideSettled: true,
    });
    expect(passes(stale, everything, { isSettled: true })).toBe(false);
    expect(passes(stale, everything, { isSettled: true, isCurrentThread: true })).toBe(true);
  });
});

describe("filterExowattSidebarThreads", () => {
  const local = makeThread();
  const remoteStale = makeThread({
    environmentId: "ssh-box" as never,
    latestUserMessageAt: "2025-01-01T00:00:00.000Z",
    updatedAt: "2025-01-01T00:00:00.000Z",
  });

  it("returns the same array when no filter is active", () => {
    const threads = [local, remoteStale];
    expect(
      filterExowattSidebarThreads(threads, {
        filter: filterState(),
        nowMs: NOW,
        primaryEnvironmentId: "local",
      }),
    ).toBe(threads);
  });

  it("applies the predicate per thread and honours the current-thread escape hatch", () => {
    const threads = [local, remoteStale];
    expect(
      filterExowattSidebarThreads(threads, {
        filter: filterState({ thisDeviceOnly: true, window: "24h" }),
        nowMs: NOW,
        primaryEnvironmentId: "local",
      }),
    ).toEqual([local]);
    expect(
      filterExowattSidebarThreads(threads, {
        filter: filterState({ thisDeviceOnly: true, window: "24h" }),
        nowMs: NOW,
        primaryEnvironmentId: "local",
        isCurrentThread: (thread) => thread === remoteStale,
      }),
    ).toEqual([local, remoteStale]);
  });
});
