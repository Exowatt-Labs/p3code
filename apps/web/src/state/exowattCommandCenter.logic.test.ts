import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type {
  RuntimeSubagent,
  RuntimeSubagentStatus,
} from "@t3tools/client-runtime/state/subagentRuntime";
import {
  DEFAULT_THREAD_SUPERVISION_POLICY,
  EnvironmentId,
  ThreadId,
  type ThreadSupervision,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { PendingApproval, PendingUserInput } from "../session-logic";
import {
  buildCommandCenterAgentCards,
  buildCommandCenterInbox,
  buildCommandCenterSubagentRows,
  canKeepAlive,
  commandCenterApprovalOptions,
  describeSupervisionPolicy,
  commandCenterInlineQuestion,
  commandCenterStatusToLight,
  deriveCommandCenterProgress,
  deriveSupervisionView,
  formatAge,
  formatCompactDuration,
  formatSettledSubagentNames,
  isLunaModel,
  resolveCommandCenterThreadStatus,
  selectDefaultFocusedThread,
  selectRouteTargets,
  subagentDetailText,
  summarizeCommandCenter,
  type ExowattCommandCenterThreadSource,
} from "./exowattCommandCenter.logic";
import type { ExowattCommandCenterWorkLogEntry } from "./exowattCommandCenterWorkLog.logic";

const NOW = Date.parse("2026-09-03T18:00:00.000Z");
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

function shell(overrides: {
  id: string;
  title?: string;
  projectId?: string;
  instanceId?: string;
  updatedAt?: string;
  hasPendingApprovals?: boolean;
  hasPendingUserInput?: boolean;
  sessionStatus?: "idle" | "starting" | "running" | "error" | null;
  lastError?: string | null;
  backgroundLiveness?: "working" | "monitoring" | null;
  turnState?: "running" | "completed" | "error" | "interrupted" | null;
  planProgress?: { step: string; completedSteps: number; totalSteps: number } | null;
  origin?: { threadId: string } | null;
  supervision?: Partial<ThreadSupervision> | null;
  relay?: boolean;
}): EnvironmentThreadShell {
  return {
    id: overrides.id,
    environmentId: "env-1",
    projectId: overrides.projectId ?? "proj-1",
    title: overrides.title ?? `Thread ${overrides.id}`,
    updatedAt: overrides.updatedAt ?? iso(-60_000),
    archivedAt: null,
    hasPendingApprovals: overrides.hasPendingApprovals ?? false,
    hasPendingUserInput: overrides.hasPendingUserInput ?? false,
    backgroundLiveness: overrides.backgroundLiveness ?? null,
    planProgress: overrides.planProgress ?? null,
    session:
      overrides.sessionStatus == null
        ? null
        : {
            status: overrides.sessionStatus,
            lastError: overrides.lastError ?? null,
            updatedAt: iso(-31 * 60_000),
          },
    latestTurn: overrides.turnState == null ? null : { state: overrides.turnState },
    origin: overrides.origin ?? null,
    supervision:
      overrides.supervision == null
        ? null
        : {
            supervisorThreadId: null,
            policy: DEFAULT_THREAD_SUPERVISION_POLICY,
            step: null,
            failureCount: 0,
            restartCount: 0,
            hold: null,
            lastActionAt: null,
            updatedAt: iso(-60_000),
            ...overrides.supervision,
          },
    modelSelection: {
      instanceId: overrides.instanceId ?? "phi",
      ...(overrides.relay ? { options: [{ id: "agentProfile", value: "relay" }] } : {}),
    },
  } as unknown as EnvironmentThreadShell;
}

function agent(overrides: {
  id: string;
  status: RuntimeSubagentStatus;
  title?: string;
  kind?: RuntimeSubagent["kind"];
  parentAgentId?: string | null;
  model?: string | null;
  progress?: string | null;
  lastToolName?: string | null;
  result?: string | null;
  error?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
}): RuntimeSubagent {
  return {
    id: overrides.id,
    kind: overrides.kind ?? "subagent",
    icon: null,
    title: overrides.title ?? overrides.id,
    role: null,
    model: overrides.model ?? null,
    effort: null,
    status: overrides.status,
    activationCount: 1,
    usage: null,
    progress: overrides.progress ?? null,
    lastToolName: overrides.lastToolName ?? null,
    result: overrides.result ?? null,
    error: overrides.error ?? null,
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
    firstSeenAt: iso(-14 * 60_000),
    startedAt: overrides.startedAt === undefined ? iso(-14 * 60_000) : overrides.startedAt,
    completedAt: overrides.completedAt ?? null,
    updatedAt: iso(-30_000),
  };
}

const PROJECTS = [
  { id: "proj-1", environmentId: "env-1", title: "p3code" },
] as unknown as ReadonlyArray<EnvironmentProject>;

function source(
  s: EnvironmentThreadShell,
  agents: ReadonlyArray<RuntimeSubagent> = [],
  extra?: {
    pendingApprovals?: ReadonlyArray<PendingApproval>;
    pendingUserInputs?: ReadonlyArray<PendingUserInput>;
    workLog?: ReadonlyArray<ExowattCommandCenterWorkLogEntry>;
  },
): ExowattCommandCenterThreadSource {
  return {
    shell: s,
    agents,
    pendingApprovals: extra?.pendingApprovals ?? [],
    pendingUserInputs: extra?.pendingUserInputs ?? [],
    workLog: extra?.workLog ?? [],
  };
}

function workLogEntry(
  kind: ExowattCommandCenterWorkLogEntry["kind"],
  targetThreadId: string,
  extra: Partial<ExowattCommandCenterWorkLogEntry["payload"]> & { createdAt?: string } = {},
): ExowattCommandCenterWorkLogEntry {
  const { createdAt, ...payload } = extra;
  return {
    id: `${kind}:${targetThreadId}:${createdAt ?? ""}`,
    kind,
    summary: kind,
    tone: "info",
    payload: {
      targetThreadId: ThreadId.make(targetThreadId),
      targetTitle: `Thread ${targetThreadId}`,
      ...payload,
    },
    createdAt: createdAt ?? iso(-30_000),
  };
}

describe("resolveCommandCenterThreadStatus", () => {
  it("ranks approval over input over a running session", () => {
    expect(
      resolveCommandCenterThreadStatus(
        shell({
          id: "a",
          hasPendingApprovals: true,
          hasPendingUserInput: true,
          sessionStatus: "running",
        }),
      ),
    ).toBe("approval");
    expect(
      resolveCommandCenterThreadStatus(
        shell({ id: "a", hasPendingUserInput: true, sessionStatus: "running" }),
      ),
    ).toBe("input");
    expect(resolveCommandCenterThreadStatus(shell({ id: "a", sessionStatus: "starting" }))).toBe(
      "working",
    );
  });

  it("shows a failed session over stale background liveness", () => {
    expect(
      resolveCommandCenterThreadStatus(
        shell({ id: "a", sessionStatus: "error", backgroundLiveness: "working" }),
      ),
    ).toBe("failed");
  });

  it("reads monitoring-only background work as listening", () => {
    expect(
      resolveCommandCenterThreadStatus(
        shell({ id: "a", sessionStatus: "idle", backgroundLiveness: "monitoring" }),
      ),
    ).toBe("listening");
  });

  it("splits resting threads into done and idle by the last turn", () => {
    expect(resolveCommandCenterThreadStatus(shell({ id: "a", turnState: "completed" }))).toBe(
      "done",
    );
    expect(resolveCommandCenterThreadStatus(shell({ id: "a", turnState: "error" }))).toBe("failed");
    expect(resolveCommandCenterThreadStatus(shell({ id: "a", turnState: "interrupted" }))).toBe(
      "idle",
    );
    expect(resolveCommandCenterThreadStatus(shell({ id: "a" }))).toBe("idle");
  });
});

describe("commandCenterStatusToLight", () => {
  it("lights working and listening as running; needs-you states stay idle (the word carries it)", () => {
    expect(commandCenterStatusToLight("working")).toBe("running");
    expect(commandCenterStatusToLight("listening")).toBe("running");
    expect(commandCenterStatusToLight("failed")).toBe("failed");
    expect(commandCenterStatusToLight("done")).toBe("completed");
    expect(commandCenterStatusToLight("approval")).toBe("idle");
    expect(commandCenterStatusToLight("input")).toBe("idle");
    expect(commandCenterStatusToLight("idle")).toBe("idle");
  });
});

describe("deriveCommandCenterProgress", () => {
  it("builds a fraction and a step label from planProgress", () => {
    const progress = deriveCommandCenterProgress(
      shell({
        id: "a",
        planProgress: { step: "Wire fleet rows", completedSteps: 2, totalSteps: 5 },
      }),
    );
    expect(progress.fraction).toBeCloseTo(0.4);
    expect(progress.label).toBe("Step 3 of 5 · Wire fleet rows");
  });

  it("never labels a step past the last one", () => {
    const progress = deriveCommandCenterProgress(
      shell({ id: "a", planProgress: { step: "Verify", completedSteps: 5, totalSteps: 5 } }),
    );
    expect(progress.fraction).toBe(1);
    expect(progress.label).toBe("Step 5 of 5 · Verify");
  });

  it("has no bar without a plan, finished or not", () => {
    expect(deriveCommandCenterProgress(shell({ id: "a" }))).toEqual({
      fraction: null,
      label: null,
    });
    expect(
      deriveCommandCenterProgress(
        shell({ id: "a", planProgress: { step: "x", completedSteps: 0, totalSteps: 0 } }),
      ),
    ).toEqual({ fraction: null, label: null });
  });
});

describe("subagent rows", () => {
  it("detects Luna from the model id", () => {
    expect(isLunaModel("luna")).toBe(true);
    expect(isLunaModel("gpt-5.6-luna-medium")).toBe(true);
    expect(isLunaModel("claude-sonnet-4-5")).toBe(false);
    expect(isLunaModel(null)).toBe(false);
  });

  it("prefers progress while live and the result or error once settled", () => {
    expect(
      subagentDetailText(
        agent({ id: "a", status: "running", progress: "Polling the feed\nmore", result: "old" }),
      ),
    ).toBe("Polling the feed");
    expect(subagentDetailText(agent({ id: "a", status: "running", lastToolName: "Bash" }))).toBe(
      "▸ Bash",
    );
    expect(
      subagentDetailText(
        agent({ id: "a", status: "failed", error: "invalid signature", progress: "x" }),
      ),
    ).toBe("invalid signature");
    expect(subagentDetailText(agent({ id: "a", status: "completed" }))).toBeNull();
  });

  it("drops workflow containers, joins model and elapsed into meta, and marks done rows", () => {
    const rows = buildCommandCenterSubagentRows(
      "env-1:t1",
      [
        agent({ id: "wf", kind: "workflow", status: "running" }),
        agent({
          id: "m1",
          kind: "workflow_agent",
          parentAgentId: "wf",
          status: "running",
          model: "luna",
        }),
        agent({
          id: "done",
          status: "completed",
          model: "claude-sonnet-4-5",
          completedAt: iso(-60_000),
        }),
      ],
      NOW,
    );
    expect(rows.map((row) => row.id)).toEqual(["m1", "done"]);
    expect(rows[0]).toMatchObject({ isLuna: true, meta: "Luna · 14m", light: "running" });
    expect(rows[1]).toMatchObject({ isLuna: false, meta: "sonnet-4-5 · done", light: "completed" });
  });
});

describe("buildCommandCenterAgentCards", () => {
  const focused = shell({ id: "cc", title: "Command center", backgroundLiveness: "monitoring" });
  const approval = shell({
    id: "ship",
    title: "Ship",
    hasPendingApprovals: true,
    updatedAt: iso(-5_000),
  });
  const working = shell({
    id: "modal",
    title: "Modal",
    sessionStatus: "running",
    planProgress: { step: "Wire rows", completedSteps: 2, totalSteps: 5 },
    updatedAt: iso(-1_000),
  });
  const done = shell({
    id: "log",
    title: "Changelog",
    turnState: "completed",
    updatedAt: iso(-2_000),
  });

  it("puts the focused thread first, then needs-you, then live, then resting", () => {
    const cards = buildCommandCenterAgentCards({
      sources: [source(done), source(working), source(approval), source(focused)],
      projects: PROJECTS,
      focused: { environmentId: EnvironmentId.make("env-1"), threadId: ThreadId.make("cc") },
      now: NOW,
    });
    expect(cards.map((card) => card.title)).toEqual([
      "Command center",
      "Ship",
      "Modal",
      "Changelog",
    ]);
    expect(cards[0]?.relation).toBe("focused");
    expect(cards[1]?.relation).toBeNull();
    expect(cards[0]?.status).toBe("listening");
    expect(cards[2]?.progress).toEqual({ fraction: 0.4, label: "Step 3 of 5 · Wire rows" });
    expect(cards[2]?.projectTitle).toBe("p3code");
    expect(cards[2]?.harnessLabel).toBe("Phi");
  });

  it("splits subagents into live rows and a settled group", () => {
    const [card] = buildCommandCenterAgentCards({
      sources: [
        source(working, [
          agent({ id: "explorer", status: "running" }),
          agent({ id: "spawner", status: "completed", completedAt: iso(-60_000) }),
          agent({ id: "asker", status: "waiting" }),
        ]),
      ],
      projects: PROJECTS,
      focused: null,
      now: NOW,
    });
    expect(card?.liveSubagents.map((row) => row.id)).toEqual(["explorer", "asker"]);
    expect(card?.settledSubagents.map((row) => row.id)).toEqual(["spawner"]);
  });

  it("names settled subagents once each", () => {
    const rows = buildCommandCenterSubagentRows(
      "k",
      [
        agent({ id: "1", title: "wait-for-readme", status: "completed" }),
        agent({ id: "2", title: "wait-for-readme", status: "completed" }),
        agent({ id: "3", title: "pr-triage", status: "completed" }),
      ],
      NOW,
    );
    expect(formatSettledSubagentNames(rows)).toBe("wait-for-readme ×2, pr-triage");
  });

  it("links dispatched-by from origin, watched-by from open listens, and the last forward", () => {
    const relay = shell({
      id: "cc",
      title: "Command center",
      relay: true,
      backgroundLiveness: "monitoring",
    });
    const worker = shell({ id: "readme", title: "Update README", origin: { threadId: "cc" } });
    const cards = buildCommandCenterAgentCards({
      sources: [
        source(worker),
        source(relay, [agent({ id: "listener", status: "running" })], {
          workLog: [
            workLogEntry("command-center.dispatched", "readme", { createdAt: iso(-90_000) }),
            workLogEntry("command-center.listen.started", "readme", {
              listenId: "l1",
              createdAt: iso(-80_000),
            }),
            workLogEntry("command-center.listen.ended", "readme", {
              listenId: "l1",
              outcome: "timeout",
              createdAt: iso(-70_000),
            }),
            workLogEntry("command-center.listen.started", "readme", {
              listenId: "l2",
              createdAt: iso(-60_000),
            }),
            workLogEntry("command-center.forwarded", "readme", { createdAt: iso(-50_000) }),
            workLogEntry("command-center.forwarded", "readme", { createdAt: iso(-20_000) }),
          ],
        }),
      ],
      projects: PROJECTS,
      focused: null,
      now: NOW,
    });
    const workerCard = cards.find((card) => card.title === "Update README");
    const relayCard = cards.find((card) => card.title === "Command center");
    expect(workerCard?.dispatchedBy).toEqual({
      threadRef: { environmentId: "env-1", threadId: "cc" },
      title: "Command center",
    });
    expect(workerCard?.watchedBy.map((link) => link.title)).toEqual(["Command center"]);
    expect(workerCard?.forwardedAt).toBe(iso(-20_000));
    expect(relayCard?.isRelay).toBe(true);
    expect(relayCard?.listeningTo.map((link) => link.title)).toEqual(["Update README"]);
    expect(relayCard?.dispatchedBy).toBeNull();
  });

  it("does not show a dead relay's leftover listen as watching", () => {
    const relay = shell({ id: "cc", title: "Command center", relay: true, turnState: "error" });
    const worker = shell({ id: "readme", title: "Update README" });
    const cards = buildCommandCenterAgentCards({
      sources: [
        source(worker),
        source(relay, [], {
          workLog: [workLogEntry("command-center.listen.started", "readme", { listenId: "l1" })],
        }),
      ],
      projects: PROJECTS,
      focused: null,
      now: NOW,
    });
    expect(cards.find((card) => card.title === "Update README")?.watchedBy).toEqual([]);
  });

  it("names an origin that is no longer tracked without a title", () => {
    const [card] = buildCommandCenterAgentCards({
      sources: [source(shell({ id: "w", origin: { threadId: "gone" } }))],
      projects: PROJECTS,
      focused: null,
      now: NOW,
    });
    expect(card?.dispatchedBy).toEqual({
      threadRef: { environmentId: "env-1", threadId: "gone" },
      title: null,
    });
  });

  it("derives the supervision view from the shell and names the supervisor", () => {
    const relay = shell({ id: "cc", title: "Command center", relay: true });
    const kept = shell({ id: "a", supervision: { supervisorThreadId: ThreadId.make("cc") } });
    const resumed = shell({ id: "b", supervision: { failureCount: 2 } });
    const restarted = shell({ id: "c", supervision: { restartCount: 1, failureCount: 1 } });
    const held = shell({
      id: "d",
      supervision: {
        failureCount: 3,
        hold: { reason: "3 failures on the same step", step: "2/5", heldAt: iso(-1_000) },
      },
    });
    const cards = buildCommandCenterAgentCards({
      sources: [source(relay), source(kept), source(resumed), source(restarted), source(held)],
      projects: PROJECTS,
      focused: null,
      now: NOW,
    });
    const view = (id: string) => cards.find((card) => card.threadRef.threadId === id)?.supervision;
    expect(view("cc")).toBeNull();
    expect(view("a")).toMatchObject({
      state: "healthy",
      label: "kept alive",
      supervisor: { title: "Command center" },
    });
    expect(view("b")).toMatchObject({ state: "resumed", label: "resumed ×2", supervisor: null });
    expect(view("c")).toMatchObject({ state: "restarted", label: "restarted once" });
    expect(view("d")).toMatchObject({
      state: "held",
      label: "held: 3 failures on the same step",
    });
    expect(view("d")?.policy).toEqual(DEFAULT_THREAD_SUPERVISION_POLICY);
  });
});

describe("deriveSupervisionView", () => {
  it("ranks a hold above restarts above resumes", () => {
    const base: ThreadSupervision = {
      supervisorThreadId: null,
      policy: DEFAULT_THREAD_SUPERVISION_POLICY,
      step: null,
      failureCount: 1,
      restartCount: 1,
      hold: { reason: "gave up", step: null, heldAt: iso(0) },
      lastActionAt: null,
      updatedAt: iso(0),
    };
    expect(deriveSupervisionView(base, null).state).toBe("held");
    expect(deriveSupervisionView({ ...base, hold: null }, null).state).toBe("restarted");
    expect(deriveSupervisionView({ ...base, hold: null, restartCount: 0 }, null).state).toBe(
      "resumed",
    );
  });
});

describe("buildCommandCenterInbox", () => {
  const approval: PendingApproval = {
    requestId: "req-1" as PendingApproval["requestId"],
    requestKind: "command" as PendingApproval["requestKind"],
    createdAt: iso(-2 * 60_000),
    detail: "gh pr merge 72 --squash\n--delete-branch",
  };
  const olderApproval: PendingApproval = {
    requestId: "req-0" as PendingApproval["requestId"],
    requestKind: "command" as PendingApproval["requestKind"],
    createdAt: iso(-9 * 60_000),
    appName: "Forca",
  };
  const question: PendingUserInput = {
    requestId: "q-1" as PendingUserInput["requestId"],
    createdAt: iso(-20 * 60_000),
    questions: [
      {
        id: "1",
        header: "Feed",
        question: "Wait for the feed, or point at staging?",
        options: [],
        multiSelect: false,
      } as unknown as PendingUserInput["questions"][number],
    ],
  };

  it("lists approvals, then questions, then failures, oldest first within each", () => {
    const items = buildCommandCenterInbox({
      sources: [
        source(
          shell({
            id: "rel",
            title: "Release",
            sessionStatus: "error",
            lastError: "notarize: invalid signature\nstack",
          }),
        ),
        source(shell({ id: "forca", title: "Forca", hasPendingUserInput: true }), [], {
          pendingUserInputs: [question],
        }),
        source(shell({ id: "ship", title: "Ship", hasPendingApprovals: true }), [], {
          pendingApprovals: [approval, olderApproval],
        }),
      ],
      now: NOW,
    });
    expect(items.map((item) => [item.kind, item.detail])).toEqual([
      ["approval", "Forca · command"],
      ["approval", "gh pr merge 72 --squash"],
      ["question", "Wait for the feed, or point at staging?"],
      ["failed", "notarize: invalid signature"],
    ]);
    expect(items[1]?.ageMs).toBe(2 * 60_000);
    expect(items[1]?.approval).toBe(approval);
    expect(items[2]?.userInput).toBe(question);
    expect(items[3]?.threadTitle).toBe("Release");
  });

  it("is empty when nothing is waiting", () => {
    expect(
      buildCommandCenterInbox({
        sources: [source(shell({ id: "a", sessionStatus: "running" }))],
        now: NOW,
      }),
    ).toEqual([]);
  });

  it("offers allow and deny when an approval has no provider-specific options", () => {
    const [item] = buildCommandCenterInbox({
      sources: [
        source(shell({ id: "ship", hasPendingApprovals: true }), [], {
          pendingApprovals: [approval],
        }),
      ],
      now: NOW,
    });
    expect(item && commandCenterApprovalOptions(item)).toEqual([
      { decision: "accept", label: "Allow" },
      { decision: "decline", label: "Deny" },
    ]);
  });

  it("keeps provider-specific approval options", () => {
    const providerApproval: PendingApproval = {
      ...approval,
      options: [
        { decision: "acceptForSession", label: "Always allow" },
        { decision: "cancel", label: "Cancel" },
      ],
    };
    const [item] = buildCommandCenterInbox({
      sources: [
        source(shell({ id: "ship", hasPendingApprovals: true }), [], {
          pendingApprovals: [providerApproval],
        }),
      ],
      now: NOW,
    });
    expect(item && commandCenterApprovalOptions(item)).toEqual(providerApproval.options);
  });

  it("only exposes one-click answers for one single-select question", () => {
    const [item] = buildCommandCenterInbox({
      sources: [
        source(shell({ id: "forca", hasPendingUserInput: true }), [], {
          pendingUserInputs: [question],
        }),
      ],
      now: NOW,
    });
    expect(item && commandCenterInlineQuestion(item)).toBeNull();

    const answerable: PendingUserInput = {
      ...question,
      questions: [
        {
          ...question.questions[0]!,
          options: [
            { label: "Wait for feed", description: "Use production" },
            { label: "Use staging", description: "Ship now" },
          ],
        },
      ],
    };
    const [answerableItem] = buildCommandCenterInbox({
      sources: [
        source(shell({ id: "forca", hasPendingUserInput: true }), [], {
          pendingUserInputs: [answerable],
        }),
      ],
      now: NOW,
    });
    expect(answerableItem && commandCenterInlineQuestion(answerableItem)).toEqual({
      questionId: "1",
      options: answerable.questions[0]?.options,
    });

    const multiSelect = {
      ...answerableItem!,
      userInput: {
        ...answerable,
        questions: [{ ...answerable.questions[0]!, multiSelect: true }],
      },
    };
    expect(commandCenterInlineQuestion(multiSelect)).toBeNull();
    expect(
      commandCenterInlineQuestion({
        ...answerableItem!,
        userInput: {
          ...answerable,
          questions: [...answerable.questions, ...answerable.questions],
        },
      }),
    ).toBeNull();
  });
});

describe("summarizeCommandCenter", () => {
  it("counts threads by status and takes needs-you from the inbox", () => {
    const cards = buildCommandCenterAgentCards({
      sources: [
        source(shell({ id: "a", sessionStatus: "running" })),
        source(shell({ id: "b", backgroundLiveness: "monitoring" })),
        source(shell({ id: "c", turnState: "completed" })),
        source(shell({ id: "d", sessionStatus: "error" })),
        source(shell({ id: "e", hasPendingApprovals: true })),
      ],
      projects: PROJECTS,
      focused: null,
      now: NOW,
    });
    const inbox = buildCommandCenterInbox({
      sources: [source(shell({ id: "d", sessionStatus: "error" }))],
      now: NOW,
    });
    expect(summarizeCommandCenter(cards, inbox)).toEqual({
      needsYou: 1,
      working: 1,
      listening: 1,
      done: 1,
      failed: 1,
    });
  });

  it("counts a thread a live relay is listening to as listening", () => {
    const cards = buildCommandCenterAgentCards({
      sources: [
        source(shell({ id: "worker", sessionStatus: "running" })),
        source(shell({ id: "cc", relay: true }), [agent({ id: "l", status: "running" })], {
          workLog: [workLogEntry("command-center.listen.started", "worker", { listenId: "l1" })],
        }),
      ],
      projects: PROJECTS,
      focused: null,
      now: NOW,
    });
    expect(summarizeCommandCenter(cards, [])).toMatchObject({ working: 1, listening: 1 });
  });
});

describe("duties", () => {
  it("describes a policy in one breath", () => {
    expect(describeSupervisionPolicy(DEFAULT_THREAD_SUPERVISION_POLICY)).toBe(
      "idle 10 min · restart once · hold after 3",
    );
    expect(
      describeSupervisionPolicy({
        idleThresholdMs: 5 * 60_000,
        maxSessionRestarts: 0,
        maxFailuresPerStep: 5,
      }),
    ).toBe("idle 5 min · no restart · hold after 5");
    expect(
      describeSupervisionPolicy({
        idleThresholdMs: 30 * 60_000,
        maxSessionRestarts: 2,
        maxFailuresPerStep: 2,
      }),
    ).toBe("idle 30 min · restart ×2 · hold after 2");
  });

  it("offers keep-alive only to unsupervised worker threads", () => {
    const view = deriveSupervisionView(
      {
        supervisorThreadId: null,
        policy: DEFAULT_THREAD_SUPERVISION_POLICY,
        step: null,
        failureCount: 0,
        restartCount: 0,
        hold: null,
        lastActionAt: null,
        updatedAt: iso(0),
      },
      null,
    );
    expect(canKeepAlive({ isRelay: false, supervision: null })).toBe(true);
    expect(canKeepAlive({ isRelay: true, supervision: null })).toBe(false);
    expect(canKeepAlive({ isRelay: false, supervision: view })).toBe(false);
  });
});

describe("selectRouteTargets", () => {
  const relay = shell({ id: "cc", title: "Command center", relay: true, updatedAt: iso(-5_000) });
  const dispatched = shell({
    id: "readme",
    title: "Update README",
    origin: { threadId: "cc" },
    updatedAt: iso(-60_000),
  });
  const forwarded = shell({ id: "colour", title: "Colour", updatedAt: iso(-10_000) });
  const stranger = shell({ id: "other", title: "Unrelated", updatedAt: iso(-1_000) });
  const sources = [
    source(stranger),
    source(dispatched),
    source(forwarded),
    source(relay, [], {
      workLog: [workLogEntry("command-center.forwarded", "colour", { createdAt: iso(-10_000) })],
    }),
  ];
  const focused = { environmentId: EnvironmentId.make("env-1"), threadId: ThreadId.make("cc") };
  const cards = buildCommandCenterAgentCards({ sources, projects: PROJECTS, focused, now: NOW });

  it("lists the relay's connected threads, most recently active first, never itself", () => {
    expect(selectRouteTargets({ cards, sources, focused })).toEqual([
      { threadId: "colour", title: "Colour" },
      { threadId: "readme", title: "Update README" },
    ]);
  });

  it("offers nothing when the focused thread is not a relay, or nothing is focused", () => {
    expect(
      selectRouteTargets({
        cards,
        sources,
        focused: { ...focused, threadId: ThreadId.make("readme") },
      }),
    ).toEqual([]);
    expect(selectRouteTargets({ cards, sources, focused: null })).toEqual([]);
  });
});

describe("selectDefaultFocusedThread", () => {
  it("prefers the live thread with the most live subagents, then recency", () => {
    const quiet = shell({ id: "quiet", turnState: "completed", updatedAt: iso(0) });
    const busy = shell({ id: "busy", backgroundLiveness: "working", updatedAt: iso(-60_000) });
    const busier = shell({ id: "busier", backgroundLiveness: "working", updatedAt: iso(-120_000) });
    expect(
      selectDefaultFocusedThread([
        source(quiet, [
          agent({ id: "x", status: "running" }),
          agent({ id: "y", status: "running" }),
        ]),
        source(busy, [agent({ id: "a", status: "running" })]),
        source(busier, [
          agent({ id: "b", status: "running" }),
          agent({ id: "c", status: "waiting" }),
        ]),
      ]),
    ).toEqual({ environmentId: "env-1", threadId: "busier" });
    expect(selectDefaultFocusedThread([source(quiet), source(busy)])).toEqual({
      environmentId: "env-1",
      threadId: "busy",
    });
    expect(selectDefaultFocusedThread([])).toBeNull();
  });

  it("prefers a relay over any other thread", () => {
    const relay = shell({
      id: "cc",
      relay: true,
      turnState: "completed",
      updatedAt: iso(-3_600_000),
    });
    const busy = shell({ id: "busy", backgroundLiveness: "working", updatedAt: iso(0) });
    expect(
      selectDefaultFocusedThread([
        source(busy, [agent({ id: "a", status: "running" })]),
        source(relay),
      ]),
    ).toEqual({ environmentId: "env-1", threadId: "cc" });
  });
});

describe("formatting", () => {
  it("formats compact durations and ages", () => {
    expect(formatCompactDuration(42_000)).toBe("42s");
    expect(formatCompactDuration(3 * 60_000)).toBe("3m");
    expect(formatCompactDuration(72 * 60_000)).toBe("1h 12m");
    expect(formatCompactDuration(2 * 3_600_000)).toBe("2h");
    expect(formatCompactDuration(3 * 86_400_000)).toBe("3d");
    expect(formatAge(10_000)).toBe("just now");
    expect(formatAge(31 * 60_000)).toBe("31m");
  });
});
