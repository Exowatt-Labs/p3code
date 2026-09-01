import { describe, expect, it } from "vite-plus/test";

import {
  compareExowattSidebarThreads,
  matchesExowattSidebarThreadFilter,
  orderExowattSidebarProjectThreads,
  resolveExowattSidebarThreadStatusGroup,
  sortExowattSidebarThreads,
  type ExowattSidebarSortableThread,
} from "./ExowattSidebarThreadSort";

type TestThread = ExowattSidebarSortableThread & {
  readonly project: string;
};

function thread(id: string, overrides: Partial<TestThread> = {}): TestThread {
  return {
    id,
    title: id,
    project: "Project A",
    createdAt: "2026-08-01T10:00:00.000Z",
    updatedAt: "2026-08-01T10:00:00.000Z",
    ...overrides,
  };
}

describe("compareExowattSidebarThreads", () => {
  it("sorts by latest activity and sinks malformed timestamps", () => {
    const sorted = sortExowattSidebarThreads(
      [
        thread("older", { latestUserMessageAt: "2026-08-01T11:00:00.000Z" }),
        thread("newer", {
          latestUserMessageAt: "invalid",
          updatedAt: "2026-08-01T12:00:00.000Z",
        }),
        thread("invalid", { createdAt: "invalid", updatedAt: "invalid" }),
      ],
      { mode: "activity" },
    );

    expect(sorted.map(({ id }) => id)).toEqual(["newer", "older", "invalid"]);
  });

  it("sorts newest-created threads first", () => {
    const sorted = sortExowattSidebarThreads(
      [
        thread("older", { createdAt: "2026-08-01T10:00:00.000Z" }),
        thread("newer", { createdAt: "2026-08-02T10:00:00.000Z" }),
      ],
      { mode: "created_at" },
    );

    expect(sorted.map(({ id }) => id)).toEqual(["newer", "older"]);
  });

  it("sorts names case-insensitively with numeric ordering", () => {
    const sorted = [
      thread("third", { title: "Workspace 10" }),
      thread("first", { title: "alpha" }),
      thread("second", { title: "Workspace 2" }),
    ].toSorted((left, right) => compareExowattSidebarThreads(left, right, { mode: "name" }));

    expect(sorted.map(({ id }) => id)).toEqual(["first", "second", "third"]);
  });

  it("orders running, needs-attention, then idle", () => {
    const running = thread("running", {
      session: {
        status: "running",
        updatedAt: "2026-08-01T10:00:00.000Z",
      },
    });
    const attention = thread("attention", { hasPendingApprovals: true });
    const idle = thread("idle");

    expect(resolveExowattSidebarThreadStatusGroup(running)).toBe("running");
    expect(resolveExowattSidebarThreadStatusGroup(attention)).toBe("needs-attention");
    expect(resolveExowattSidebarThreadStatusGroup(idle)).toBe("idle");
    expect(
      sortExowattSidebarThreads([idle, attention, running], { mode: "status" }).map(({ id }) => id),
    ).toEqual(["running", "attention", "idle"]);
  });

  it("groups by project before applying the selected sort", () => {
    const sorted = sortExowattSidebarThreads(
      [
        thread("b-new", {
          project: "Project B",
          updatedAt: "2026-08-03T10:00:00.000Z",
        }),
        thread("a-old", {
          project: "Project A",
          updatedAt: "2026-08-01T10:00:00.000Z",
        }),
        thread("a-new", {
          project: "Project A",
          updatedAt: "2026-08-02T10:00:00.000Z",
        }),
      ],
      {
        mode: "activity",
        groupByProject: true,
        getProjectGroupKey: (item) => item.project,
      },
    );

    expect(sorted.map(({ id }) => id)).toEqual(["a-new", "a-old", "b-new"]);
  });

  it("keeps pinned threads first without disturbing their manual order", () => {
    const sorted = sortExowattSidebarThreads(
      [
        thread("pinned-second", { pinnedAt: "2026-08-01T10:00:00.000Z" }),
        thread("newest", { updatedAt: "2026-08-03T10:00:00.000Z" }),
        thread("pinned-first", { pinnedAt: "2026-08-02T10:00:00.000Z" }),
        thread("older", { updatedAt: "2026-08-02T10:00:00.000Z" }),
      ],
      { mode: "activity" },
    );

    expect(sorted.map(({ id }) => id)).toEqual([
      "pinned-second",
      "pinned-first",
      "newest",
      "older",
    ]);
  });
});

describe("matchesExowattSidebarThreadFilter", () => {
  it("keeps everything under the all filter", () => {
    expect(matchesExowattSidebarThreadFilter(thread("a"), "all")).toBe(true);
  });

  it("matches running, needs-attention and pinned threads by their signals", () => {
    const running = thread("running", { backgroundLiveness: "working" });
    const attention = thread("attention", { hasPendingApprovals: true });
    const pinned = thread("pinned", { pinnedAt: "2026-08-01T10:00:00.000Z" });
    const idle = thread("idle");

    expect(matchesExowattSidebarThreadFilter(running, "running")).toBe(true);
    expect(matchesExowattSidebarThreadFilter(idle, "running")).toBe(false);
    expect(matchesExowattSidebarThreadFilter(attention, "needs-attention")).toBe(true);
    expect(matchesExowattSidebarThreadFilter(running, "needs-attention")).toBe(false);
    expect(matchesExowattSidebarThreadFilter(pinned, "pinned")).toBe(true);
    expect(matchesExowattSidebarThreadFilter(idle, "pinned")).toBe(false);
  });
});

describe("orderExowattSidebarProjectThreads", () => {
  it("filters first and then sorts with pinned threads on top", () => {
    const ordered = orderExowattSidebarProjectThreads(
      [
        thread("idle-old", { updatedAt: "2026-08-01T09:00:00.000Z" }),
        thread("running-old", {
          backgroundLiveness: "working",
          updatedAt: "2026-08-01T09:30:00.000Z",
        }),
        thread("running-new", {
          backgroundLiveness: "working",
          updatedAt: "2026-08-01T11:00:00.000Z",
        }),
        thread("running-pinned", {
          backgroundLiveness: "working",
          pinnedAt: "2026-08-01T08:00:00.000Z",
          updatedAt: "2026-08-01T08:00:00.000Z",
        }),
      ],
      { mode: "activity", filter: "running" },
    );

    expect(ordered.map(({ id }) => id)).toEqual(["running-pinned", "running-new", "running-old"]);
  });

  it("returns the same ordering as the plain sort when no filter is active", () => {
    const threads = [thread("b", { title: "Bravo" }), thread("a", { title: "alpha" })];
    expect(orderExowattSidebarProjectThreads(threads, { mode: "name", filter: "all" })).toEqual(
      sortExowattSidebarThreads(threads, { mode: "name" }),
    );
  });
});
