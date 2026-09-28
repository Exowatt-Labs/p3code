import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EventId,
  type OrchestrationCommand,
  ThreadId,
  WORKTREE_SETUP_ACTIVITY_KIND,
  WorktreeSetupSnapshot,
  worktreeSetupActivityId,
  type WorktreeSetupPhase,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as OrchestrationEngine from "./orchestration/Services/OrchestrationEngine.ts";
import * as ProjectionSnapshotQuery from "./orchestration/Services/ProjectionSnapshotQuery.ts";
import * as ServerRuntimeStartup from "./serverRuntimeStartup.ts";

const startedAt = "2026-08-20T12:00:00.000Z";

const snapshotFor = (
  threadId: ThreadId,
  phase: WorktreeSetupPhase,
  agentStatus: "pending" | "done" = phase === "running" ? "pending" : "done",
): WorktreeSetupSnapshot => {
  const asyncSetupRunning = phase === "running" && agentStatus === "done";
  return {
    threadId,
    phase,
    startedAt,
    endedAt: phase === "running" ? null : startedAt,
    branch: "feature",
    baseRef: "main",
    worktreePath: null,
    setupScript: asyncSetupRunning
      ? { name: "Setup", command: "pnpm install", terminalId: "setup-1" }
      : null,
    stages: [
      {
        id: "checkout",
        status: "done",
        startedAt,
        endedAt: startedAt,
        percent: null,
        detail: null,
        tail: [],
      },
      {
        id: "setup-script",
        status: phase === "running" ? (asyncSetupRunning ? "running" : "pending") : "done",
        startedAt: asyncSetupRunning || phase !== "running" ? startedAt : null,
        endedAt: phase === "running" ? null : startedAt,
        percent: null,
        detail: null,
        tail: [],
      },
      {
        id: "agent",
        status: agentStatus,
        startedAt: agentStatus === "done" ? startedAt : null,
        endedAt: agentStatus === "done" ? startedAt : null,
        percent: null,
        detail: null,
        tail: [],
      },
    ],
    error: null,
    sequence: 4,
  };
};

const recordedSetup = (id: string, phase: WorktreeSetupPhase, agentStatus?: "pending" | "done") => {
  const threadId = ThreadId.make(id);
  return {
    id: EventId.make(worktreeSetupActivityId(threadId)),
    tone: "info" as const,
    kind: WORKTREE_SETUP_ACTIVITY_KIND,
    summary: "Setting up worktree",
    payload: snapshotFor(threadId, phase, agentStatus),
    turnId: null,
    createdAt: startedAt,
  };
};

const run = (
  activities: ReadonlyArray<ReturnType<typeof recordedSetup>>,
  projectedTurnStarted: ReadonlyArray<ThreadId> = [],
) =>
  Effect.gen(function* () {
    const dispatched: Array<OrchestrationCommand> = [];
    yield* ServerRuntimeStartup.reconcileWorktreeSetups.pipe(
      Effect.provideService(ProjectionSnapshotQuery.ProjectionSnapshotQuery, {
        listActivitiesByKind: (kind: string) =>
          Effect.succeed(kind === WORKTREE_SETUP_ACTIVITY_KIND ? activities : []),
        getThreadShellById: (threadId: ThreadId) =>
          Effect.succeed(
            projectedTurnStarted.includes(threadId)
              ? Option.some({ latestTurn: { startedAt } })
              : Option.none(),
          ),
      } as unknown as ProjectionSnapshotQuery.ProjectionSnapshotQuery["Service"]),
      Effect.provideService(OrchestrationEngine.OrchestrationEngineService, {
        readEvents: () => Stream.empty,
        readThreadEvents: () => Stream.empty,
        getThreadReplayStats: () => Effect.die("unused"),
        dispatch: (command) =>
          Effect.sync(() => {
            dispatched.push(command);
            return { sequence: dispatched.length };
          }),
        streamDomainEvents: Stream.empty,
        subscribeDomainEvents: Effect.succeed(Stream.empty),
        latestSequence: Effect.succeed(0),
      }),
      Effect.provide(NodeServices.layer),
    );
    return dispatched;
  });

it.effect("marks setups still recorded as running failed after a restart", () =>
  Effect.gen(function* () {
    const dispatched = yield* run([
      recordedSetup("thread-running", "running"),
      recordedSetup("thread-done", "done"),
      recordedSetup("thread-failed", "failed"),
    ]);

    assert.equal(dispatched.length, 1);
    const command = dispatched[0]!;
    assert.equal(command.type, "thread.activity.append");
    if (command.type !== "thread.activity.append") return;
    assert.equal(command.threadId, ThreadId.make("thread-running"));
    assert.equal(command.activity.id, worktreeSetupActivityId(ThreadId.make("thread-running")));
    assert.equal(command.activity.tone, "error");
    const payload = yield* Schema.decodeUnknownEffect(WorktreeSetupSnapshot)(
      command.activity.payload,
    );
    assert.equal(payload.phase, "failed");
    assert.isNotNull(payload.endedAt);
    assert.equal(payload.sequence, 5);
    assert.deepEqual(
      payload.stages.map((stage) => stage.status),
      ["done", "failed", "failed"],
    );
  }),
);

it.effect("uses the projected turn to settle a stale setup record", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread-projected-turn");
    const dispatched = yield* run([recordedSetup("thread-projected-turn", "running")], [threadId]);

    assert.equal(dispatched.length, 1);
    const command = dispatched[0]!;
    if (command.type !== "thread.activity.append") return assert.fail(command.type);
    assert.equal(command.activity.tone, "info");
    assert.equal(command.activity.summary, "Worktree ready");
    const payload = yield* Schema.decodeUnknownEffect(WorktreeSetupSnapshot)(
      command.activity.payload,
    );
    assert.equal(payload.phase, "done");
    assert.isNull(payload.error);
    assert.deepEqual(
      payload.stages.map((stage) => stage.status),
      ["done", "skipped", "done"],
    );
  }),
);

it.effect("preserves a setup-script failure in the reconciled activity tone", () =>
  Effect.gen(function* () {
    const recorded = recordedSetup("thread-script-failed", "running", "done");
    const dispatched = yield* run([
      {
        ...recorded,
        payload: {
          ...recorded.payload,
          stages: recorded.payload.stages.map((stage) =>
            stage.id === "setup-script"
              ? { ...stage, status: "failed" as const, endedAt: startedAt }
              : stage,
          ),
        },
      },
    ]);

    assert.equal(dispatched.length, 1);
    const command = dispatched[0]!;
    if (command.type !== "thread.activity.append") return assert.fail(command.type);
    assert.equal(command.activity.tone, "error");
    assert.equal(command.activity.summary, "Worktree ready");
    const payload = yield* Schema.decodeUnknownEffect(WorktreeSetupSnapshot)(
      command.activity.payload,
    );
    assert.deepEqual(
      payload.stages.map((stage) => stage.status),
      ["done", "failed", "done"],
    );
  }),
);

it.effect(
  "settles an async setup script whose turn already started without failing the setup",
  () =>
    Effect.gen(function* () {
      const dispatched = yield* run([recordedSetup("thread-async", "running", "done")]);

      assert.equal(dispatched.length, 1);
      const command = dispatched[0]!;
      if (command.type !== "thread.activity.append") return assert.fail(command.type);
      assert.equal(command.activity.tone, "error");
      assert.equal(command.activity.summary, "Setup script interrupted by a server restart");
      const payload = yield* Schema.decodeUnknownEffect(WorktreeSetupSnapshot)(
        command.activity.payload,
      );
      // The turn is live; only the background script was lost. Nothing asks the
      // user to resend, and the setup reads as done with a failed script stage.
      assert.equal(payload.phase, "done");
      assert.isNull(payload.error);
      assert.deepEqual(
        payload.stages.map((stage) => stage.status),
        ["done", "failed", "done"],
      );
    }),
);
