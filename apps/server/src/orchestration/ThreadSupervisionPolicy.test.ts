import {
  DEFAULT_THREAD_SUPERVISION_POLICY,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type OrchestrationLatestTurn,
  type OrchestrationThreadActivity,
  type OrchestrationThreadShell,
  type ThreadSupervision,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  currentPlanStep,
  decideSupervisionAction,
  isSupervisionCandidate,
  latestPlanFromActivities,
  observeThreadForSupervision,
  supervisionNudgeText,
} from "./ThreadSupervisionPolicy.ts";

const NOW = "2026-09-03T12:00:00.000Z";
const TEN_MIN_AGO = "2026-09-03T11:50:00.000Z";
const ELEVEN_MIN_AGO = "2026-09-03T11:49:00.000Z";
const FIVE_MIN_AGO = "2026-09-03T11:55:00.000Z";
const SUPERVISOR = ThreadId.make("thread-command-center");

function supervision(overrides: Partial<ThreadSupervision> = {}): ThreadSupervision {
  return {
    supervisorThreadId: SUPERVISOR,
    policy: DEFAULT_THREAD_SUPERVISION_POLICY,
    step: null,
    failureCount: 0,
    restartCount: 0,
    hold: null,
    lastActionAt: null,
    updatedAt: "2026-09-03T11:00:00.000Z",
    ...overrides,
  };
}

function latestTurn(overrides: Partial<OrchestrationLatestTurn> = {}): OrchestrationLatestTurn {
  return {
    turnId: TurnId.make("turn-1"),
    state: "completed",
    requestedAt: "2026-09-03T11:40:00.000Z",
    startedAt: "2026-09-03T11:40:01.000Z",
    completedAt: ELEVEN_MIN_AGO,
    assistantMessageId: MessageId.make("message-1"),
    ...overrides,
  };
}

function thread(overrides: Partial<OrchestrationThreadShell> = {}): OrchestrationThreadShell {
  return {
    id: ThreadId.make("thread-worker"),
    projectId: ProjectId.make("project"),
    title: "Release watcher",
    modelSelection: { instanceId: ProviderInstanceId.make("phi"), model: "luna" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    pullRequests: [],
    latestTurn: latestTurn(),
    createdAt: "2026-09-03T11:00:00.000Z",
    updatedAt: ELEVEN_MIN_AGO,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    session: null,
    latestUserMessageAt: "2026-09-03T11:39:00.000Z",
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    supervision: supervision(),
    ...overrides,
  };
}

function planActivity(
  id: string,
  plan: ReadonlyArray<{ step: string; status: string }>,
  extra: Partial<OrchestrationThreadActivity> = {},
): OrchestrationThreadActivity {
  return {
    id: EventId.make(id),
    tone: "info",
    kind: "turn.plan.updated",
    summary: "Plan updated",
    payload: { plan },
    turnId: TurnId.make("turn-1"),
    createdAt: "2026-09-03T11:45:00.000Z",
    ...extra,
  };
}

describe("isSupervisionCandidate", () => {
  it("wants supervised, un-held, unarchived threads only", () => {
    expect(isSupervisionCandidate(thread())).toBe(true);
    expect(isSupervisionCandidate(thread({ supervision: null }))).toBe(false);
    expect(isSupervisionCandidate(thread({ supervision: undefined }))).toBe(false);
    expect(
      isSupervisionCandidate(
        thread({
          supervision: supervision({ hold: { reason: "failure-limit", step: null, heldAt: NOW } }),
        }),
      ),
    ).toBe(false);
    expect(isSupervisionCandidate(thread({ archivedAt: NOW }))).toBe(false);
  });
});

describe("observeThreadForSupervision", () => {
  it("sees an idle thread once the threshold has passed", () => {
    expect(observeThreadForSupervision(thread(), NOW)).toEqual({
      kind: "idle",
      since: ELEVEN_MIN_AGO,
    });
    expect(
      observeThreadForSupervision(
        thread({ latestTurn: latestTurn({ completedAt: TEN_MIN_AGO }) }),
        NOW,
      ),
    ).toEqual({ kind: "idle", since: TEN_MIN_AGO });
    expect(
      observeThreadForSupervision(
        thread({ latestTurn: latestTurn({ completedAt: FIVE_MIN_AGO }) }),
        NOW,
      ),
    ).toBeNull();
  });

  it("honours a custom idle threshold", () => {
    const quick = thread({
      latestTurn: latestTurn({ completedAt: FIVE_MIN_AGO }),
      supervision: supervision({
        policy: { ...DEFAULT_THREAD_SUPERVISION_POLICY, idleThresholdMs: 60_000 },
      }),
    });
    expect(observeThreadForSupervision(quick, NOW)?.kind).toBe("idle");
  });

  it("sees a crashed thread immediately", () => {
    expect(
      observeThreadForSupervision(
        thread({ latestTurn: latestTurn({ state: "error", completedAt: FIVE_MIN_AGO }) }),
        NOW,
      ),
    ).toEqual({ kind: "crashed", since: FIVE_MIN_AGO });
    expect(
      observeThreadForSupervision(
        thread({
          latestTurn: latestTurn({ completedAt: FIVE_MIN_AGO }),
          session: {
            threadId: ThreadId.make("thread-worker"),
            status: "error",
            providerName: "phi",
            runtimeMode: "full-access",
            activeTurnId: null,
            lastError: "boom",
            updatedAt: FIVE_MIN_AGO,
          },
        }),
        NOW,
      ),
    ).toEqual({ kind: "crashed", since: FIVE_MIN_AGO });
  });

  it("stays out of the way while the thread is working or waiting on a human", () => {
    expect(
      observeThreadForSupervision(
        thread({ latestTurn: latestTurn({ state: "running", completedAt: null }) }),
        NOW,
      ),
    ).toBeNull();
    expect(
      observeThreadForSupervision(
        thread({
          session: {
            threadId: ThreadId.make("thread-worker"),
            status: "running",
            providerName: "phi",
            runtimeMode: "full-access",
            activeTurnId: TurnId.make("turn-2"),
            lastError: null,
            updatedAt: NOW,
          },
        }),
        NOW,
      ),
    ).toBeNull();
    expect(observeThreadForSupervision(thread({ hasPendingApprovals: true }), NOW)).toBeNull();
    expect(observeThreadForSupervision(thread({ hasPendingUserInput: true }), NOW)).toBeNull();
    expect(
      observeThreadForSupervision(thread({ hasActionableProposedPlan: true }), NOW),
    ).toBeNull();
    // The user interrupted it: that is a decision, not a stall.
    expect(
      observeThreadForSupervision(
        thread({ latestTurn: latestTurn({ state: "interrupted" }) }),
        NOW,
      ),
    ).toBeNull();
    // A user message newer than the last turn means someone is driving.
    expect(
      observeThreadForSupervision(thread({ latestUserMessageAt: FIVE_MIN_AGO }), NOW),
    ).toBeNull();
    expect(observeThreadForSupervision(thread({ latestTurn: null }), NOW)).toBeNull();
  });

  it("acts at most once per settled turn", () => {
    // The supervisor already acted after this turn settled: wait for the next one.
    expect(
      observeThreadForSupervision(
        thread({ supervision: supervision({ lastActionAt: FIVE_MIN_AGO }) }),
        NOW,
      ),
    ).toBeNull();
    // A turn that settled after the last action is fair game again.
    expect(
      observeThreadForSupervision(
        thread({ supervision: supervision({ lastActionAt: "2026-09-03T11:30:00.000Z" }) }),
        NOW,
      )?.kind,
    ).toBe("idle");
  });
});

describe("plan extraction", () => {
  it("takes the newest plan and reports its current step", () => {
    const activities = [
      planActivity("evt-1", [{ step: "Write tests", status: "inProgress" }], {
        sequence: 10,
        createdAt: "2026-09-03T11:30:00.000Z",
      }),
      planActivity(
        "evt-2",
        [
          { step: "Write tests", status: "completed" },
          { step: "Wire the API", status: "pending" },
        ],
        { sequence: 20, createdAt: "2026-09-03T11:45:00.000Z" },
      ),
      { ...planActivity("evt-3", []), kind: "turn.completed", payload: {} },
    ];
    expect(currentPlanStep(latestPlanFromActivities(activities))).toBe("Wire the API");
    expect(currentPlanStep(latestPlanFromActivities([activities[0]!]))).toBe("Write tests");
    expect(currentPlanStep(latestPlanFromActivities([]))).toBeNull();
    expect(
      currentPlanStep(
        latestPlanFromActivities([planActivity("evt-4", [{ step: "Done", status: "completed" }])]),
      ),
    ).toBeNull();
    // Malformed payloads are ignored rather than trusted.
    expect(
      latestPlanFromActivities([{ ...planActivity("evt-5", []), payload: { plan: "nope" } }]),
    ).toBeNull();
  });
});

describe("decideSupervisionAction", () => {
  const idle = { kind: "idle", since: ELEVEN_MIN_AGO } as const;
  const crashed = { kind: "crashed", since: FIVE_MIN_AGO } as const;

  it("resumes an idle thread with an unfinished step and lets a finished one rest", () => {
    expect(
      decideSupervisionAction({
        supervision: supervision(),
        observation: idle,
        step: "Wire",
        now: NOW,
      }),
    ).toEqual({ action: "resume", step: "Wire", idleMs: 11 * 60_000 });
    expect(
      decideSupervisionAction({
        supervision: supervision(),
        observation: idle,
        step: null,
        now: NOW,
      }),
    ).toBeNull();
  });

  it("restarts a crashed thread once, then holds", () => {
    expect(
      decideSupervisionAction({
        supervision: supervision(),
        observation: crashed,
        step: null,
        now: NOW,
      }),
    ).toEqual({ action: "restart", step: null });
    expect(
      decideSupervisionAction({
        supervision: supervision({ step: "Wire", restartCount: 1, failureCount: 1 }),
        observation: crashed,
        step: "Wire",
        now: NOW,
      }),
    ).toEqual({ action: "hold", step: "Wire", reason: "restart-limit" });
    // Progress to a new step earns a fresh restart.
    expect(
      decideSupervisionAction({
        supervision: supervision({ step: "Wire", restartCount: 1, failureCount: 1 }),
        observation: crashed,
        step: "Ship",
        now: NOW,
      }),
    ).toEqual({ action: "restart", step: "Ship" });
  });

  it("holds after the per-step failure limit", () => {
    const stuck = supervision({ step: "Wire", failureCount: 3 });
    expect(
      decideSupervisionAction({ supervision: stuck, observation: idle, step: "Wire", now: NOW }),
    ).toEqual({ action: "hold", step: "Wire", reason: "failure-limit" });
    expect(
      decideSupervisionAction({
        supervision: supervision({ step: "Wire", failureCount: 3, restartCount: 0 }),
        observation: crashed,
        step: "Wire",
        now: NOW,
      }),
    ).toEqual({ action: "hold", step: "Wire", reason: "failure-limit" });
    expect(
      decideSupervisionAction({
        supervision: supervision({ step: "Wire", failureCount: 2 }),
        observation: idle,
        step: "Wire",
        now: NOW,
      })?.action,
    ).toBe("resume");
    expect(
      decideSupervisionAction({ supervision: stuck, observation: idle, step: "Ship", now: NOW })
        ?.action,
    ).toBe("resume");
  });
});

describe("supervisionNudgeText", () => {
  it("is a fixed, non-planning nudge and empty for a hold", () => {
    expect(supervisionNudgeText({ action: "resume", step: "Wire", idleMs: 11 * 60_000 })).toContain(
      "idle for 11 minutes",
    );
    expect(supervisionNudgeText({ action: "restart", step: null })).toContain("ended in an error");
    expect(
      supervisionNudgeText({ action: "hold", step: null, reason: "restart-limit" }),
    ).toBeNull();
  });
});
