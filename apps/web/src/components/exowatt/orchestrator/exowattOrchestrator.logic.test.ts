import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ExowattThreadSignal } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { exowattTestRuntime, makeExowattSidebarThread } from "../exowattSidebarTestFixtures";
import {
  buildOrchestratorBoard,
  clampSplit,
  groupOrchestratorBoard,
  resolveOrchestratorThread,
} from "./exowattOrchestrator.logic";

const thread = (overrides: Record<string, unknown>) =>
  makeExowattSidebarThread(overrides) as unknown as EnvironmentThreadShell;

const signal = (
  threadId: string,
  lane: ExowattThreadSignal["lane"],
  title: string,
): ExowattThreadSignal =>
  ({
    id: `${threadId}-${title}`,
    threadId,
    lane,
    title,
    detail: null,
    links: [],
    createdAt: "2026-10-23T10:00:00.000Z",
    ackedAt: null,
    ui: null,
  }) as unknown as ExowattThreadSignal;

describe("resolveOrchestratorThread", () => {
  const shells = [
    thread({ id: "a" }),
    thread({ id: "pinned", pinnedAt: "2026-10-01T00:00:00.000Z", pinOrderKey: "a0" }),
  ];
  it("defaults to the first pinned thread", () => {
    expect(resolveOrchestratorThread(shells, null)?.id).toBe("pinned");
  });
  it("prefers the chosen thread while it exists", () => {
    expect(
      resolveOrchestratorThread(shells, { environmentId: "local", threadId: "a" } as never)?.id,
    ).toBe("a");
    expect(
      resolveOrchestratorThread(shells, { environmentId: "local", threadId: "gone" } as never)?.id,
    ).toBe("pinned");
  });
});

describe("buildOrchestratorBoard", () => {
  it("rolls subagent signals up, hides settled threads and puts needs-you first", () => {
    const shells = [
      thread({ id: "orch" }),
      thread({ id: "done", updatedAt: "2026-10-23T12:00:00.000Z" }),
      thread({ id: "busy", runtime: exowattTestRuntime("running") }),
      thread({ id: "asks" }),
      thread({
        id: "child",
        lineage: { parentThreadId: "asks", relationshipToParent: "subagent", rootThreadId: "asks" },
      }),
      thread({ id: "old", settledOverride: "settled" }),
    ];
    const cards = buildOrchestratorBoard({
      shells,
      orchestrator: { environmentId: "local", id: "orch" } as never,
      signals: [
        signal("done", "red", "flaky test"),
        signal("done", "green", "shipped"),
        signal("child", "yellow", "sign in to Ramp"),
        signal("old", "red", "ignored"),
        signal("asks", "ui", "a panel"),
      ],
    });
    expect(cards.map((card) => card.thread.id)).toEqual(["asks", "done", "busy"]);
    expect(cards[0]!.yellows.map((s) => s.title)).toEqual(["sign in to Ramp"]);
    expect(cards[0]!.signalIds).toHaveLength(1);
    expect(cards[1]!.final?.title).toBe("shipped");
    expect(cards[1]!.signalIds).toHaveLength(2);
    expect(cards[1]!.yellows).toEqual([]);
    expect(cards[2]!.status).toBe("working");
  });
});

describe("groupOrchestratorBoard", () => {
  it("orders needs, errors, working, done, quiet and drops empty groups", () => {
    const shells = [
      thread({ id: "orch" }),
      thread({ id: "idle" }),
      thread({ id: "busy", runtime: exowattTestRuntime("running") }),
      thread({ id: "won" }),
      thread({ id: "asks" }),
    ];
    const cards = buildOrchestratorBoard({
      shells,
      orchestrator: { environmentId: "local", id: "orch" } as never,
      signals: [signal("won", "green", "shipped"), signal("asks", "yellow", "sign in")],
    });
    expect(
      groupOrchestratorBoard(cards).map((group) => [group.id, group.cards.map((c) => c.thread.id)]),
    ).toEqual([
      ["needs", ["asks"]],
      ["working", ["busy"]],
      ["done", ["won"]],
      ["quiet", ["idle"]],
    ]);
  });

  it("clamps the split", () => {
    expect(clampSplit(0.1)).toBe(0.3);
    expect(clampSplit(0.9)).toBe(0.7);
    expect(clampSplit(Number.NaN)).toBe(0.42);
  });
});
