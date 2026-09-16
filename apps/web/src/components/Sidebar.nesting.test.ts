import { describe, expect, it } from "vite-plus/test";

import { buildSidebarNesting, type SidebarNestingShelves } from "./Sidebar.nesting";

type Thread = {
  id: string;
  project: string;
  origin: string | null;
  status?: "needs-you" | "running";
};

const emptyShelves = (): SidebarNestingShelves<Thread> => ({
  pinned: [],
  active: [],
  snoozed: [],
  settled: [],
  visibleSnoozed: [],
  renderedSettled: [],
});

function nest(
  threadsBySection: readonly (readonly Thread[])[],
  options: {
    enabled?: boolean;
    collapsed?: readonly string[];
    collapsedSections?: readonly number[];
  } = {},
) {
  return buildSidebarNesting({
    sections: threadsBySection.map((active, index) => ({
      shelves: { ...emptyShelves(), active },
      collapsed: options.collapsedSections?.includes(index) ?? false,
    })),
    enabled: options.enabled ?? true,
    collapsedKeys: new Set(options.collapsed ?? []),
    keyOf: (thread) => thread.id,
    originKeyOf: (thread) => thread.origin,
    statusOf: (thread) => thread.status ?? null,
  });
}

function activeRows(result: ReturnType<typeof nest>, section = 0) {
  return result.sections[section]!.shelves.active;
}

describe("buildSidebarNesting", () => {
  it("inserts a child directly after its origin", () => {
    const result = nest([
      [
        { id: "parent", project: "a", origin: null },
        { id: "other", project: "a", origin: null },
        { id: "child", project: "a", origin: "parent" },
      ],
    ]);

    expect(activeRows(result).map((row) => row.thread.id)).toEqual(["parent", "child", "other"]);
    expect(activeRows(result)[1]).toMatchObject({ depth: 1, parentKey: "parent" });
  });

  it("keeps multiple children in their existing sort order", () => {
    const result = nest([
      [
        { id: "parent", project: "a", origin: null },
        { id: "second", project: "a", origin: "parent" },
        { id: "first", project: "a", origin: "parent" },
      ],
    ]);

    expect(activeRows(result).map((row) => row.thread.id)).toEqual(["parent", "second", "first"]);
  });

  it("moves a cross-project child beside its visible origin", () => {
    const result = nest([
      [{ id: "parent", project: "a", origin: null }],
      [{ id: "child", project: "b", origin: "parent" }],
    ]);

    expect(activeRows(result, 0).map((row) => row.thread.id)).toEqual(["parent", "child"]);
    expect(activeRows(result, 1)).toHaveLength(0);
  });

  it("keeps mixed same-root descendants in source order", () => {
    const result = nest([
      [
        { id: "parent", project: "a", origin: null },
        { id: "local-child", project: "a", origin: "parent" },
      ],
      [{ id: "cross-project-child", project: "b", origin: "parent" }],
    ]);

    expect(activeRows(result, 0).map((row) => row.thread.id)).toEqual([
      "parent",
      "local-child",
      "cross-project-child",
    ]);
    expect(activeRows(result, 1)).toHaveLength(0);
  });

  it("never nests across a collapsed project section", () => {
    // A child inside a collapsed section must stay hidden there rather than
    // resurfacing under its origin in a visible section.
    const childHidden = nest(
      [
        [{ id: "parent", project: "a", origin: null }],
        [{ id: "child", project: "b", origin: "parent" }],
      ],
      { collapsedSections: [1] },
    );
    expect(activeRows(childHidden, 0).map((row) => row.thread.id)).toEqual(["parent"]);
    expect(activeRows(childHidden, 1).map((row) => row.thread.id)).toEqual(["child"]);
    expect(activeRows(childHidden, 1)[0]!.depth).toBe(0);

    // A visible child must not move under an origin whose section is collapsed.
    const originHidden = nest(
      [
        [{ id: "parent", project: "a", origin: null }],
        [{ id: "child", project: "b", origin: "parent" }],
      ],
      { collapsedSections: [0] },
    );
    expect(activeRows(originHidden, 0).map((row) => row.thread.id)).toEqual(["parent"]);
    expect(activeRows(originHidden, 1).map((row) => row.thread.id)).toEqual(["child"]);

    // Same-section nesting is unaffected by that section being collapsed.
    const sameSection = nest(
      [
        [
          { id: "parent", project: "a", origin: null },
          { id: "child", project: "a", origin: "parent" },
        ],
      ],
      { collapsedSections: [0] },
    );
    expect(activeRows(sameSection).map((row) => row.depth)).toEqual([0, 1]);
  });

  it("leaves absent origins flat", () => {
    const result = nest([[{ id: "child", project: "a", origin: "archived" }]]);

    expect(activeRows(result).map((row) => row.thread.id)).toEqual(["child"]);
    expect(activeRows(result)[0]!.depth).toBe(0);
  });

  it("flattens grandchildren to the same visual level", () => {
    const result = nest([
      [
        { id: "parent", project: "a", origin: null },
        { id: "child", project: "a", origin: "parent" },
        { id: "grandchild", project: "a", origin: "child" },
      ],
    ]);

    expect(activeRows(result).map((row) => row.thread.id)).toEqual([
      "parent",
      "child",
      "grandchild",
    ]);
    expect(activeRows(result).map((row) => row.depth)).toEqual([0, 1, 1]);
    expect(activeRows(result)[1]!.hasChildren).toBe(true);
  });

  it("does not cross pinned and active section boundaries", () => {
    const result = buildSidebarNesting({
      sections: [
        { shelves: { ...emptyShelves(), pinned: [{ id: "parent", project: "a", origin: null }] } },
        {
          shelves: { ...emptyShelves(), active: [{ id: "child", project: "a", origin: "parent" }] },
        },
      ],
      enabled: true,
      collapsedKeys: new Set(),
      keyOf: (thread) => thread.id,
      originKeyOf: (thread) => thread.origin,
      statusOf: () => null,
    });

    expect(result.sections[0]!.shelves.pinned[0]!.depth).toBe(0);
    expect(result.sections[1]!.shelves.active[0]!.depth).toBe(0);
  });

  it("hides collapsed descendants from the visible order and rolls up status", () => {
    const result = nest(
      [
        [
          { id: "parent", project: "a", origin: null },
          { id: "needs", project: "a", origin: "parent", status: "needs-you" },
          { id: "running", project: "a", origin: "parent", status: "running" },
          { id: "sibling", project: "a", origin: null },
        ],
      ],
      { collapsed: ["parent"] },
    );

    expect(activeRows(result).map((row) => row.thread.id)).toEqual(["parent", "sibling"]);
    expect(result.statusRollupByKey.get("parent")).toEqual({ needsYou: true, running: true });
  });
});
