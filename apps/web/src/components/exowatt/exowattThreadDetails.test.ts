import { describe, expect, it } from "vite-plus/test";

import type { HubArtifact, HubOutputs } from "~/lib/hubArtifacts";

import {
  exowattThreadDetailsOutputs,
  exowattThreadTouchedGit,
  resolveExowattThreadStatus,
} from "./exowattThreadDetails";

const NOW = Date.parse("2026-11-17T12:00:00.000Z");

type StatusInput = Parameters<typeof resolveExowattThreadStatus>[0];

const idle: StatusInput = {
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  pendingSubagentRequest: null,
  hasAwaitingHumanHandback: false,
  hasActionableProposedPlan: false,
  interactionMode: "default",
  runtime: null,
  latestRun: null,
  blockedOnThreadWait: false,
  pendingBackgroundTasks: [],
  snoozedUntil: null,
  source: { latestWorkspaceState: null },
};

const run = (status: string, completedAt: string | null = "2026-11-17T10:00:00.000Z") =>
  ({
    runId: "run-1",
    status,
    requestedAt: "2026-11-17T09:00:00.000Z",
    startedAt: "2026-11-17T09:00:00.000Z",
    completedAt,
    assistantMessageId: null,
  }) as unknown as StatusInput["latestRun"];

const runtime = (status: string, lastError: string | null = null) =>
  ({
    status,
    activeRunId: "run-1",
    activityStartedAt: "2026-11-17T11:48:00.000Z",
    providerInstanceId: "phi",
    providerName: null,
    lastError,
    updatedAt: "2026-11-17T11:59:00.000Z",
  }) as unknown as StatusInput["runtime"];

const task = {
  kind: "subagent",
  taskId: "t1",
} as unknown as StatusInput["pendingBackgroundTasks"][number];

describe("resolveExowattThreadStatus", () => {
  it.each([
    ["no runs", idle, { tone: "idle", label: "No runs yet" }],
    [
      "approval first",
      { ...idle, hasPendingApprovals: true, runtime: runtime("running") },
      { tone: "needs-you", label: "Needs your approval" },
    ],
    [
      "Phi hand-back carries its question",
      {
        ...idle,
        hasAwaitingHumanHandback: true,
        latestRun: run("completed"),
        source: { latestWorkspaceState: { endState: "awaiting-human", question: " Ship it? " } },
      } as StatusInput,
      {
        tone: "needs-you",
        label: "Waiting on you",
        detail: "Ship it?",
        time: { at: "2026-11-17T10:00:00.000Z", kind: "ago" },
      },
    ],
    [
      "running counts from the activity start",
      {
        ...idle,
        runtime: runtime("running"),
        latestRun: run("running", null),
        pendingBackgroundTasks: [task, task],
      },
      {
        tone: "working",
        label: "Working",
        detail: "2 background tasks",
        time: { at: "2026-11-17T11:48:00.000Z", kind: "elapsed" },
      },
    ],
    [
      "blocked on a thread wait",
      { ...idle, runtime: runtime("running"), blockedOnThreadWait: true },
      { tone: "waiting", label: "Waiting on another thread" },
    ],
    [
      "held by a subagent after the turn",
      { ...idle, latestRun: run("completed"), pendingBackgroundTasks: [task] },
      { tone: "waiting", label: "Waiting on background work" },
    ],
    [
      "failure shows its error",
      { ...idle, latestRun: run("failed"), runtime: runtime("failed", "Provider crashed") },
      { tone: "failed", label: "Failed", detail: "Provider crashed" },
    ],
    [
      "snoozed until later",
      { ...idle, latestRun: run("completed"), snoozedUntil: "2026-11-18T09:00:00.000Z" },
      { tone: "snoozed", time: { at: "2026-11-18T09:00:00.000Z", kind: "until" } },
    ],
    [
      "an expired snooze reads as finished",
      { ...idle, latestRun: run("completed"), snoozedUntil: "2026-11-17T11:00:00.000Z" },
      { tone: "done", label: "Finished" },
    ],
    ["interrupted", { ...idle, latestRun: run("interrupted") }, { tone: "idle", label: "Stopped" }],
  ] as const)("%s", (_name, thread, expected) => {
    expect(resolveExowattThreadStatus(thread as StatusInput, NOW)).toMatchObject(expected);
  });
});

describe("exowattThreadTouchedGit", () => {
  const plain = {
    branch: null,
    worktreePath: null,
    pullRequests: [],
    linkedPullRequest: null,
    branchPullRequest: null,
  };
  it.each([
    [null, false],
    [plain, false],
    [{ ...plain, branch: "main" }, true],
    [{ ...plain, worktreePath: "/w/t" }, true],
    [{ ...plain, pullRequests: [{}] }, true],
  ] as const)("%o -> %s", (thread, expected) => {
    expect(exowattThreadTouchedGit(thread as never)).toBe(expected);
  });
});

describe("exowattThreadDetailsOutputs", () => {
  const artifact = (key: string, lastSeenAt: string, extra: Partial<HubArtifact> = {}) =>
    ({ kind: "link-output", key, label: key, lastSeenAt, ...extra }) as HubArtifact;
  const empty: HubOutputs = {
    pinned: [],
    files: [],
    codeFiles: [],
    pullRequests: [],
    commits: [],
    links: [],
    previews: [],
    attachments: [],
    notes: [],
    total: 0,
    hidden: [],
  };

  it("keeps pinned first, then newest, and leaves code, commits and linked pull requests out", () => {
    const outputs: HubOutputs = {
      ...empty,
      pinned: [artifact("pinned", "2026-11-01")],
      links: [artifact("old-link", "2026-11-02")],
      files: [{ id: "documents", label: "Documents", artifacts: [artifact("doc", "2026-11-04")] }],
      previews: [artifact("preview", "2026-11-03")],
      codeFiles: [artifact("code", "2026-11-09")],
      commits: [artifact("commit", "2026-11-09")],
      pullRequests: [artifact("linked-pr", "2026-11-09"), artifact("mentioned-pr", "2026-11-05")],
    };
    const result = exowattThreadDetailsOutputs(outputs, 3, new Set(["linked-pr"]));
    expect(result.rows.map((row) => row.key)).toEqual(["pinned", "mentioned-pr", "doc"]);
    expect(result.total).toBe(5);
  });
});
