import { describe, expect, it } from "vite-plus/test";

import {
  isPhiSubagentLaunch,
  phiLostSubagentRuns,
  phiSubagentCompletionStatus,
  phiSubagentFromRun,
  phiSubagentFromSuperviewAgent,
  phiSubagentRunsFromToolResult,
  phiSubagentSummary,
  phiSubagentTaskStatus,
  phiSubagentTypedUsage,
} from "./PhiSubagents.ts";

describe("Phi subagent normalization", () => {
  it("folds a tool-result run entry into a snapshot", () => {
    const snapshot = phiSubagentFromRun({
      runId: "run-1",
      handle: "auditor-AB12",
      name: "auditor",
      task: "  Audit auth  ",
      model: "anthropic/claude-sonnet",
      status: "working",
      usage: { input: 10, output: 5, turns: 2, toolCalls: 3, cost: 0.5 },
      timeline: [
        { kind: "tool", name: "read" },
        { kind: "text", text: "thinking" },
        { kind: "tool", name: "bash" },
      ],
      finalText: "",
      startedAt: 100,
    });
    expect(snapshot).toEqual({
      runId: "run-1",
      name: "auditor",
      handle: "auditor-AB12",
      task: "Audit auth",
      agentName: undefined,
      model: "anthropic/claude-sonnet",
      status: "running",
      activity: undefined,
      lastToolName: "bash",
      errorMessage: undefined,
      finalText: undefined,
      usage: { input: 10, output: 5, turns: 2, toolCalls: 3, costUsd: 0.5 },
      startedAt: 100,
      endedAt: undefined,
      monitorTargetThreadId: undefined,
    });
  });

  it("reads the Exowatt monitor target from run and superview records", () => {
    expect(
      phiSubagentFromRun({ runId: "r", monitorTarget: { threadId: " thread-9 " } })
        ?.monitorTargetThreadId,
    ).toBe("thread-9");
    expect(
      phiSubagentFromRun({ runId: "r", monitorTarget: "thread-9" })?.monitorTargetThreadId,
    ).toBe("thread-9");
    expect(
      phiSubagentFromRun({ runId: "r", monitorTarget: { threadId: "" } })?.monitorTargetThreadId,
    ).toBeUndefined();
    expect(
      phiSubagentFromRun({ runId: "r", monitorTarget: 7 })?.monitorTargetThreadId,
    ).toBeUndefined();
    expect(
      phiSubagentFromSuperviewAgent({
        agentKey: "run-1",
        kind: "subagent",
        monitorTarget: { threadId: "thread-9" },
      })?.monitorTargetThreadId,
    ).toBe("thread-9");
  });

  it("falls back to handle then runId for the display name and ignores unknown runs", () => {
    expect(phiSubagentFromRun({ runId: "r", handle: "h" })?.name).toBe("h");
    expect(phiSubagentFromRun({ id: "r" })?.name).toBe("r");
    expect(phiSubagentFromRun({ name: "no-id" })).toBeUndefined();
    expect(phiSubagentFromRun("nope")).toBeUndefined();
    expect(phiSubagentFromRun({ runId: "r", status: "weird" })?.status).toBe("unknown");
  });

  it("collects every run in a subagent tool result", () => {
    const runs = phiSubagentRunsFromToolResult({
      content: [],
      details: { mode: "parallel", runs: [{ runId: "a" }, { bogus: true }, { runId: "b" }] },
    });
    expect(runs.map((run) => run.runId)).toEqual(["a", "b"]);
    expect(phiSubagentRunsFromToolResult({ details: {} })).toEqual([]);
    expect(phiSubagentRunsFromToolResult(undefined)).toEqual([]);
  });

  it("reads superview agent rows and skips the parent's own presence", () => {
    const snapshot = phiSubagentFromSuperviewAgent({
      agentKey: "run-1",
      displayName: "auditor",
      kind: "subagent",
      status: "idle",
      activity: { tool: "edit src/x.ts" },
      safeActivity: { kind: "tool", name: "edit" },
      turns: 4,
      tokens: { input: 100, output: 20 },
      costUsd: 0.02,
      startedAt: 1,
      endedAt: 9,
    });
    expect(snapshot).toMatchObject({
      runId: "run-1",
      name: "auditor",
      status: "idle",
      activity: "edit src/x.ts",
      lastToolName: "edit",
      usage: { input: 100, output: 20, turns: 4, toolCalls: undefined, costUsd: 0.02 },
      startedAt: 1,
      endedAt: 9,
    });
    expect(phiSubagentFromSuperviewAgent({ agentKey: "main", kind: "main" })).toBeUndefined();
    expect(
      phiSubagentFromSuperviewAgent({ agentKey: "x", kind: "subagent", activity: "plain text" })
        ?.activity,
    ).toBe("plain text");
  });

  it("maps run statuses onto the task vocabulary", () => {
    expect(phiSubagentTaskStatus("pending")).toBe("pending");
    expect(phiSubagentTaskStatus("running")).toBe("running");
    expect(phiSubagentTaskStatus("idle")).toBe("idle");
    expect(phiSubagentTaskStatus("done")).toBe("completed");
    expect(phiSubagentTaskStatus("failed")).toBe("failed");
    expect(phiSubagentTaskStatus("aborted")).toBe("cancelled");
    expect(phiSubagentTaskStatus("unknown")).toBeUndefined();
    expect(phiSubagentCompletionStatus("done")).toBe("completed");
    expect(phiSubagentCompletionStatus("failed")).toBe("failed");
    expect(phiSubagentCompletionStatus("aborted")).toBe("stopped");
  });

  it("derives typed usage with duration only when both timestamps are present", () => {
    expect(phiSubagentTypedUsage(undefined, 1, 2)).toBeUndefined();
    expect(
      phiSubagentTypedUsage(
        { input: 10.4, output: 5.6, turns: 1, toolCalls: 2, costUsd: undefined },
        1_000,
        4_000,
      ),
    ).toEqual({
      totalTokens: 16,
      inputTokens: 10,
      outputTokens: 6,
      toolUses: 2,
      durationMs: 3_000,
    });
    expect(
      phiSubagentTypedUsage(
        { input: 1, output: 1, turns: 1, toolCalls: undefined, costUsd: undefined },
        5_000,
        undefined,
      ),
    ).toEqual({ totalTokens: 2, inputTokens: 1, outputTokens: 1 });
  });

  it("leads failed summaries with the error and truncates long text", () => {
    const base = phiSubagentFromRun({ runId: "r" })!;
    expect(phiSubagentSummary(base)).toBeUndefined();
    expect(
      phiSubagentSummary({ ...base, status: "failed", errorMessage: "boom", finalText: "report" }),
    ).toBe("boom\n\nreport");
    expect(
      phiSubagentSummary({ ...base, status: "done", errorMessage: "stale", finalText: "ok" }),
    ).toBe("ok");
    const summary = phiSubagentSummary({ ...base, finalText: "x".repeat(5_000) })!;
    expect(summary.length).toBe(4_000);
    expect(summary.endsWith("…")).toBe(true);
  });

  it("extracts lost runs and recognizes launch calls", () => {
    expect(
      phiLostSubagentRuns({ runIds: ["a", "", 3, " b "], names: ["alpha", "", "", " "] }),
    ).toEqual([
      { runId: "a", name: "alpha" },
      { runId: "b", name: "b" },
    ]);
    expect(phiLostSubagentRuns({ runIds: ["a"] })).toEqual([{ runId: "a", name: "a" }]);
    expect(phiLostSubagentRuns({})).toEqual([]);
    expect(isPhiSubagentLaunch({ task: "do it" })).toBe(true);
    expect(isPhiSubagentLaunch({ action: "run", tasks: [] })).toBe(true);
    expect(isPhiSubagentLaunch({ chain: [] })).toBe(true);
    expect(isPhiSubagentLaunch({ action: "list" })).toBe(false);
    expect(isPhiSubagentLaunch({ action: "wait", runId: "r" })).toBe(false);
    expect(isPhiSubagentLaunch(null)).toBe(false);
  });
});
