import { describe, expect, it } from "vite-plus/test";
import type { OrchestrationThreadActivity } from "@t3tools/contracts";

import {
  appendLiveSubagentActivities,
  deriveSubagentHistory,
  deriveSubagentTelemetry,
  type SubagentHistorySource,
} from "./subagentHistory.ts";

let counter = 0;
function row(
  kind: string,
  payload: Record<string, unknown>,
  options: { at?: string; id?: string; sequence?: number | null; summary?: string } = {},
): SubagentHistorySource {
  counter += 1;
  const at = options.at ?? `2026-09-01T10:00:${String(counter).padStart(2, "0")}.000Z`;
  return {
    sequence: options.sequence === undefined ? counter : options.sequence,
    activity: {
      id: options.id ?? `a-${counter}`,
      tone: "info",
      kind,
      summary: options.summary ?? kind,
      payload,
      turnId: null,
      createdAt: at,
    } as unknown as OrchestrationThreadActivity,
  };
}

describe("deriveSubagentHistory", () => {
  it("orders by event sequence, emits status transitions once, and keeps every step", () => {
    const sources = [
      row("task.progress", { taskId: "a", summary: "step 2" }, { sequence: 3 }),
      row("task.started", { taskId: "a", title: "worker" }, { sequence: 1 }),
      row("task.progress", { taskId: "a", summary: "step 1" }, { sequence: 2 }),
      // Same summary re-persisted: collapses into the previous entry.
      row("task.progress", { taskId: "a", summary: "step 2" }, { sequence: 4 }),
      row("task.progress", { taskId: "b", summary: "other agent" }, { sequence: 5 }),
      row(
        "tool.completed",
        { agentId: "a", detail: "ls -la", status: "completed" },
        {
          sequence: 6,
          summary: "Ran command",
        },
      ),
      row("task.updated", { taskId: "a", status: "running" }, { sequence: 7 }),
      row("task.completed", { taskId: "a", summary: "all done" }, { sequence: 8 }),
      row("task.completed", { taskId: "a", summary: "all done" }, { sequence: 9 }),
    ];

    const history = deriveSubagentHistory(sources, "a");
    expect(history.map((entry) => [entry.kind, entry.title, entry.body])).toEqual([
      ["start", "worker", null],
      ["progress", "step 1", null],
      ["progress", "step 2", null],
      ["tool", "Ran command · completed", "ls -la"],
      ["status", "completed", null],
      ["result", "Result", "all done"],
    ]);
    // Sequence wins over createdAt: the shuffled fixture rows come out in
    // sequence order (start=seq1 → step1=seq2 → step2=seq3 ...).
    expect(history.slice(0, 3).map((entry) => entry.at)).toEqual([
      sources[1]!.activity.createdAt,
      sources[2]!.activity.createdAt,
      sources[0]!.activity.createdAt,
    ]);
  });

  it("falls back to createdAt ordering for live rows without a sequence", () => {
    const loaded = row("task.progress", { taskId: "a", summary: "from page" }, { sequence: 10 });
    const live1 = row("task.progress", { taskId: "a", summary: "live 1" }, { sequence: null });
    const live2 = row("task.progress", { taskId: "a", summary: "live 2" }, { sequence: null });
    const history = deriveSubagentHistory([live2, loaded, live1], "a");
    expect(history.map((entry) => entry.title)).toEqual(["from page", "live 1", "live 2"]);
  });

  it("surfaces reasoning summaries, messages, tool heartbeats, and errors as typed entries", () => {
    const history = deriveSubagentHistory(
      [
        row("task.progress", {
          taskId: "a",
          summary: "reasoning",
          reasoningSummary: "Checking the tests first",
        }),
        row("task.progress", { taskId: "a", summary: "assistant message", messageText: "Done." }),
        row("tool.progress", { taskId: "a", toolName: "Bash", elapsedSeconds: 12 }),
        row("task.progress", { taskId: "a", lastToolName: "Read" }),
        row("task.updated", { taskId: "a", status: "failed", error: "boom" }),
      ],
      "a",
    );
    expect(history.map((entry) => [entry.kind, entry.title, entry.body])).toEqual([
      ["progress", "reasoning", null],
      ["reasoning", "Reasoning summary", "Checking the tests first"],
      ["progress", "assistant message", null],
      ["message", "Message", "Done."],
      ["tool", "Bash · 12s", null],
      ["tool", "Read", null],
      ["status", "failed", null],
      ["error", "Error", "boom"],
    ]);
  });
});

describe("deriveSubagentTelemetry", () => {
  it("max-merges cumulative usage frames and reports unreported fields as null", () => {
    const history = deriveSubagentHistory(
      [
        row("task.progress", {
          taskId: "a",
          usageSnapshot: true,
          typedUsage: { totalTokens: 100, inputTokens: 80, outputTokens: 20 },
        }),
        // Late/duplicate frame with a smaller total must not shrink anything.
        row("task.progress", {
          taskId: "a",
          usageSnapshot: true,
          typedUsage: { totalTokens: 90, inputTokens: 70, outputTokens: 20 },
        }),
        row("task.completed", {
          taskId: "a",
          typedUsage: { totalTokens: 250, inputTokens: 200, outputTokens: 50, toolUses: 3 },
        }),
      ],
      "a",
    );
    const usageEntries = history.filter((entry) => entry.kind === "usage");
    // The shrinking frame produced no new usage entry.
    expect(usageEntries.map((entry) => entry.usage?.totalTokens)).toEqual([100, 250]);

    const telemetry = deriveSubagentTelemetry(history);
    expect(telemetry.usage).toEqual({
      totalTokens: 250,
      inputTokens: 200,
      outputTokens: 50,
      toolUses: 3,
    });
    const byLabel = new Map(telemetry.fields.map((field) => [field.label, field.value]));
    expect(byLabel.get("Total tokens")).toBe(250);
    // Claude/Phi-shaped usage: reasoning tokens were never reported → gap, not 0.
    expect(byLabel.get("Reasoning (thinking) tokens")).toBeNull();
    expect(byLabel.get("Cached input tokens")).toBeNull();
    expect(byLabel.get("Duration (ms)")).toBeNull();
    expect(telemetry.reasoningSummaryCount).toBe(0);
  });

  it("reports reasoning tokens and summaries when the provider supplies them (Codex-shaped)", () => {
    const history = deriveSubagentHistory(
      [
        row("task.progress", {
          taskId: "a",
          typedUsage: {
            totalTokens: 500,
            inputTokens: 300,
            cachedInputTokens: 100,
            outputTokens: 200,
            reasoningOutputTokens: 120,
          },
        }),
        row("task.progress", { taskId: "a", summary: "reasoning", reasoningSummary: "Plan A" }),
        row("task.progress", { taskId: "a", summary: "reasoning", reasoningSummary: "Plan B" }),
      ],
      "a",
    );
    const telemetry = deriveSubagentTelemetry(history);
    const byLabel = new Map(telemetry.fields.map((field) => [field.label, field.value]));
    expect(byLabel.get("Reasoning (thinking) tokens")).toBe(120);
    expect(byLabel.get("Cached input tokens")).toBe(100);
    expect(telemetry.reasoningSummaryCount).toBe(2);
  });

  it("folds tool-count-only usage frames into the previous usage row (Claude per-tool frames)", () => {
    const history = deriveSubagentHistory(
      [
        row("task.progress", { taskId: "a", typedUsage: { totalTokens: 100, toolUses: 1 } }),
        row("task.progress", { taskId: "a", lastToolName: "Read" }),
        row("task.progress", { taskId: "a", typedUsage: { totalTokens: 100, toolUses: 2 } }),
        row("task.progress", { taskId: "a", lastToolName: "Bash" }),
        row("task.progress", { taskId: "a", typedUsage: { totalTokens: 100, toolUses: 3 } }),
        row("task.progress", { taskId: "a", typedUsage: { totalTokens: 140, toolUses: 3 } }),
      ],
      "a",
    );
    expect(history.map((entry) => entry.kind)).toEqual(["usage", "tool", "tool", "usage"]);
    expect(history[0]!.usage).toEqual({ totalTokens: 100, toolUses: 3 });
    expect(deriveSubagentTelemetry(history).usage).toEqual({ totalTokens: 140, toolUses: 3 });
  });

  it("is empty for an agent with no rows", () => {
    const telemetry = deriveSubagentTelemetry(deriveSubagentHistory([], "a"));
    expect(telemetry.usage).toBeNull();
    expect(telemetry.fields.every((field) => field.value === null)).toBe(true);
  });
});

describe("appendLiveSubagentActivities", () => {
  it("appends only new (id, createdAt) rows for this agent and keeps identity when nothing changed", () => {
    const loaded = [
      row(
        "task.progress",
        { taskId: "a", summary: "old" },
        { id: "task-progress:t:a", at: "2026-09-01T10:00:00.000Z" },
      ),
    ];
    const replaced = row(
      "task.progress",
      { taskId: "a", summary: "new" },
      { id: "task-progress:t:a", at: "2026-09-01T10:00:05.000Z", sequence: null },
    ).activity;
    const foreign = row(
      "task.progress",
      { taskId: "b", summary: "b" },
      { sequence: null },
    ).activity;

    const once = appendLiveSubagentActivities(
      loaded,
      [loaded[0]!.activity, replaced, foreign],
      "a",
    );
    expect(once).toHaveLength(2);
    expect(once[1]).toEqual({ sequence: null, activity: replaced });

    const twice = appendLiveSubagentActivities(once, [replaced, foreign], "a");
    expect(twice).toBe(once);
  });
});
