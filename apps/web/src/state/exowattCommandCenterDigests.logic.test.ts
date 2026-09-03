import type { OrchestrationThreadActivity } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { deriveExowattCommandCenterDigests } from "./exowattCommandCenterDigests.logic";

function completion(input: {
  id: string;
  taskId: string;
  status?: string;
  summary?: string;
  error?: string;
  agentKind?: string;
  taskType?: string;
  title?: string;
  role?: string;
  model?: string;
  tone?: "info" | "error";
  sequence?: number;
  marked?: boolean;
}): OrchestrationThreadActivity {
  return {
    id: input.id,
    kind: "task.completed",
    tone: input.tone ?? "info",
    summary: input.summary ?? "Task completed",
    payload: {
      taskId: input.taskId,
      status: input.status ?? "completed",
      agentKind: input.agentKind ?? "agent",
      taskType: input.taskType ?? "subagent",
      ...(input.marked === false ? {} : { resultOrigin: "subagent-results" }),
      ...(input.summary ? { summary: input.summary } : {}),
      ...(input.error ? { error: input.error } : {}),
      ...(input.title ? { title: input.title } : {}),
      ...(input.role ? { role: input.role } : {}),
      ...(input.model ? { model: input.model } : {}),
    },
    turnId: null,
    createdAt: `2026-09-03T20:00:0${input.sequence ?? 0}.000Z`,
    ...(input.sequence === undefined ? {} : { sequence: input.sequence }),
  } as unknown as OrchestrationThreadActivity;
}

describe("deriveExowattCommandCenterDigests", () => {
  it("projects successful agent completions with source metadata", () => {
    expect(
      deriveExowattCommandCenterDigests([
        completion({
          id: "done",
          taskId: "release-watcher",
          summary: "PR #72 is green and waiting for approval.",
          title: "release-watcher",
          role: "listener",
          model: "luna",
          sequence: 1,
        }),
      ]),
    ).toEqual([
      {
        id: "command-center-digest:release-watcher",
        taskId: "release-watcher",
        title: "release-watcher",
        role: "listener",
        model: "luna",
        text: "PR #72 is green and waiting for approval.",
        tone: "info",
        turnId: null,
        createdAt: "2026-09-03T20:00:01.000Z",
      },
    ]);
  });

  it("derives tone only from lifecycle facts", () => {
    const digests = deriveExowattCommandCenterDigests([
      completion({
        id: "failed",
        taskId: "notarizer",
        status: "failed",
        error: "Invalid signature",
        summary: "ignored after error",
        tone: "error",
        sequence: 1,
      }),
      completion({
        id: "stopped",
        taskId: "old-listener",
        status: "stopped",
        summary: "Stopped by user",
        sequence: 2,
      }),
    ]);
    expect(digests.map(({ taskId, text, tone }) => ({ taskId, text, tone }))).toEqual([
      { taskId: "notarizer", text: "Invalid signature", tone: "error" },
      { taskId: "old-listener", text: "Stopped by user", tone: "muted" },
    ]);
  });

  it("ignores unmarked results, background tasks, workflow containers, and empty completions", () => {
    expect(
      deriveExowattCommandCenterDigests([
        completion({
          id: "ordinary",
          taskId: "ordinary-agent",
          marked: false,
          summary: "ordinary task result",
        }),
        completion({
          id: "background",
          taskId: "shell",
          agentKind: "background",
          summary: "not a report",
        }),
        completion({
          id: "workflow",
          taskId: "wf",
          taskType: "local_workflow",
          summary: "container",
        }),
        completion({ id: "empty", taskId: "empty" }),
      ]),
    ).toEqual([]);
  });

  it("uses the later enriched completion once per task", () => {
    const digests = deriveExowattCommandCenterDigests([
      completion({ id: "bare", taskId: "watcher", sequence: 1 }),
      completion({
        id: "enriched",
        taskId: "watcher",
        summary: "Everything is green.",
        title: "release-watcher",
        sequence: 2,
      }),
      completion({
        id: "duplicate",
        taskId: "watcher",
        summary: "Final report.",
        title: "release-watcher",
        sequence: 3,
      }),
    ]);
    expect(digests).toHaveLength(1);
    expect(digests[0]).toMatchObject({
      taskId: "watcher",
      text: "Final report.",
      createdAt: "2026-09-03T20:00:03.000Z",
    });
  });
});
