import {
  DEFAULT_THREAD_SUPERVISION_POLICY,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type OrchestrationCommand,
  type OrchestrationLatestTurn,
  type OrchestrationShellSnapshot,
  type OrchestrationThread,
  type OrchestrationThreadActivity,
  type OrchestrationThreadShell,
  type ThreadSupervision,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";

import { ServerActivation } from "../serverActivation.ts";
import { OrchestrationCommandInvariantError } from "./Errors.ts";
import {
  OrchestrationEngineService,
  type OrchestrationEngineShape,
} from "./Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "./Services/ProjectionSnapshotQuery.ts";
import * as ThreadSupervisionReactor from "./ThreadSupervisionReactor.ts";

const NOW = "2026-09-03T12:00:00.000Z";
const ELEVEN_MIN_AGO = "2026-09-03T11:49:00.000Z";
const FIVE_MIN_AGO = "2026-09-03T11:55:00.000Z";
const PROJECT_ID = ProjectId.make("supervision-project");
const SUPERVISOR_ID = ThreadId.make("thread-command-center");
const WORKER_ID = ThreadId.make("thread-worker");

let uuidCounter = 0;
const testCrypto = Crypto.make({
  randomBytes: (size) => {
    uuidCounter += 1;
    const bytes = new Uint8Array(size);
    bytes[size - 1] = uuidCounter & 0xff;
    bytes[size - 2] = (uuidCounter >> 8) & 0xff;
    return bytes;
  },
  digest: (_algorithm, data) => Effect.succeed(data),
});

function supervision(overrides: Partial<ThreadSupervision> = {}): ThreadSupervision {
  return {
    supervisorThreadId: SUPERVISOR_ID,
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

function makeThread(
  id: ThreadId,
  overrides: Partial<OrchestrationThreadShell> = {},
): OrchestrationThreadShell {
  return {
    id,
    projectId: PROJECT_ID,
    title: id === SUPERVISOR_ID ? "Command Center" : "Release watcher",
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
    ...overrides,
  };
}

function planActivity(
  plan: ReadonlyArray<{ step: string; status: string }>,
): OrchestrationThreadActivity {
  return {
    id: EventId.make("evt-plan"),
    tone: "info",
    kind: "turn.plan.updated",
    summary: "Plan updated",
    payload: { plan },
    turnId: TurnId.make("turn-1"),
    createdAt: "2026-09-03T11:45:00.000Z",
  };
}

const UNFINISHED_PLAN = planActivity([
  { step: "Write tests", status: "completed" },
  { step: "Wire the API", status: "inProgress" },
]);
const FINISHED_PLAN = planActivity([{ step: "Write tests", status: "completed" }]);

interface HarnessOptions {
  readonly threads: ReadonlyArray<OrchestrationThreadShell>;
  readonly activities?: ReadonlyArray<OrchestrationThreadActivity>;
  readonly rejectRecord?: boolean;
}

const makeHarness = Effect.fn("makeThreadSupervisionHarness")(function* (options: HarnessOptions) {
  const commands = yield* Ref.make<ReadonlyArray<OrchestrationCommand>>([]);
  const detailReads = yield* Ref.make<ReadonlyArray<ThreadId>>([]);
  const snapshot: OrchestrationShellSnapshot = {
    snapshotSequence: 41,
    projects: [
      {
        id: PROJECT_ID,
        title: "Supervision",
        workspaceRoot: "/workspace/supervision",
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-09-03T11:00:00.000Z",
        updatedAt: NOW,
      },
    ],
    threads: options.threads,
    updatedAt: NOW,
  };

  const dispatch: OrchestrationEngineShape["dispatch"] = (command) =>
    Ref.update(commands, (recorded) => [...recorded, command]).pipe(
      Effect.andThen(
        options.rejectRecord === true && command.type === "thread.supervision.record"
          ? Effect.fail(
              new OrchestrationCommandInvariantError({
                commandType: command.type,
                detail: "thread changed before the sweep decision was applied",
              }),
            )
          : Effect.void,
      ),
      Effect.as({ sequence: 42 }),
    );

  const dependencies = Layer.mergeAll(
    Layer.mock(ProjectionSnapshotQuery)({
      getShellSnapshot: () => Effect.succeed(snapshot),
      getThreadDetailById: (threadId) =>
        Ref.update(detailReads, (reads) => [...reads, threadId]).pipe(
          Effect.as(
            Option.some({
              id: threadId,
              activities: options.activities ?? [],
            } as unknown as OrchestrationThread),
          ),
        ),
    }),
    Layer.mock(OrchestrationEngineService)({
      readEvents: () => Stream.empty,
      dispatch,
      streamDomainEvents: Stream.empty,
      latestSequence: Effect.succeed(41),
    }),
    Layer.succeed(ServerActivation, Effect.void),
    Layer.succeed(Crypto.Crypto, testCrypto),
  );

  return {
    commands,
    detailReads,
    layer: ThreadSupervisionReactor.layer.pipe(Layer.provide(dependencies)),
  };
});

interface Harness {
  readonly commands: Ref.Ref<ReadonlyArray<OrchestrationCommand>>;
  readonly detailReads: Ref.Ref<ReadonlyArray<ThreadId>>;
  readonly layer: Layer.Layer<ThreadSupervisionReactor.ThreadSupervisionReactor>;
}

const runSweep = (fixture: Harness) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(NOW));
    const reactor = yield* ThreadSupervisionReactor.ThreadSupervisionReactor;
    yield* reactor.sweep;
    return yield* Ref.get(fixture.commands);
  }).pipe(Effect.provide(fixture.layer), Effect.scoped);

describe("ThreadSupervisionReactor", () => {
  it.effect("says nothing when supervised threads are fine", () =>
    Effect.gen(function* () {
      const fixture = yield* makeHarness({
        threads: [
          makeThread(SUPERVISOR_ID),
          // Working right now.
          makeThread(WORKER_ID, {
            supervision: supervision(),
            latestTurn: latestTurn({ state: "running", completedAt: null }),
          }),
          // Idle but not long enough.
          makeThread(ThreadId.make("thread-recent"), {
            supervision: supervision(),
            latestTurn: latestTurn({ completedAt: FIVE_MIN_AGO }),
          }),
          // Waiting on the user: not the supervisor's business.
          makeThread(ThreadId.make("thread-blocked"), {
            supervision: supervision(),
            hasPendingUserInput: true,
          }),
          // Already on hold.
          makeThread(ThreadId.make("thread-held"), {
            supervision: supervision({
              hold: { reason: "failure-limit", step: "Wire the API", heldAt: FIVE_MIN_AGO },
            }),
          }),
          // Not supervised at all.
          makeThread(ThreadId.make("thread-plain")),
        ],
        activities: [UNFINISHED_PLAN],
      });
      const commands = yield* runSweep(fixture);
      assert.deepStrictEqual(commands, []);
      assert.deepStrictEqual(yield* Ref.get(fixture.detailReads), []);
    }),
  );

  it.effect("lets an idle thread rest when its plan is finished", () =>
    Effect.gen(function* () {
      const fixture = yield* makeHarness({
        threads: [makeThread(SUPERVISOR_ID), makeThread(WORKER_ID, { supervision: supervision() })],
        activities: [FINISHED_PLAN],
      });
      const commands = yield* runSweep(fixture);
      assert.deepStrictEqual(commands, []);
      assert.deepStrictEqual(yield* Ref.get(fixture.detailReads), [WORKER_ID]);
    }),
  );

  it.effect("resumes an idle thread with an unfinished plan and tells both threads", () =>
    Effect.gen(function* () {
      const fixture = yield* makeHarness({
        threads: [makeThread(SUPERVISOR_ID), makeThread(WORKER_ID, { supervision: supervision() })],
        activities: [UNFINISHED_PLAN],
      });
      const commands = yield* runSweep(fixture);
      assert.deepStrictEqual(
        commands.map((command) => command.type),
        [
          "thread.supervision.record",
          "thread.turn.start",
          "thread.activity.append",
          "thread.activity.append",
        ],
      );
      const [record, nudge, workerActivity, supervisorActivity] = commands;
      assert.strictEqual(record?.type, "thread.supervision.record");
      if (record?.type !== "thread.supervision.record") return;
      assert.deepStrictEqual(
        {
          threadId: record.threadId,
          snapshotSequence: record.snapshotSequence,
          action: record.action,
          step: record.step,
        },
        { threadId: WORKER_ID, snapshotSequence: 41, action: "resume", step: "Wire the API" },
      );
      assert.strictEqual(nudge?.type, "thread.turn.start");
      if (nudge?.type !== "thread.turn.start") return;
      assert.strictEqual(nudge.threadId, WORKER_ID);
      assert.strictEqual(nudge.message.role, "user");
      assert.include(nudge.message.text, "[supervisor]");
      assert.include(nudge.message.text, "idle for 11 minutes");
      assert.include(nudge.message.text, "Wire the API");
      assert.deepStrictEqual(nudge.origin, { threadId: SUPERVISOR_ID });
      assert.strictEqual(nudge.runtimeMode, "full-access");
      assert.strictEqual(nudge.createdAt, NOW);

      assert.strictEqual(workerActivity?.type, "thread.activity.append");
      if (workerActivity?.type !== "thread.activity.append") return;
      assert.strictEqual(workerActivity.threadId, WORKER_ID);
      assert.strictEqual(workerActivity.activity.kind, "supervision.resume");
      assert.strictEqual(workerActivity.activity.tone, "info");
      assert.strictEqual(supervisorActivity?.type, "thread.activity.append");
      if (supervisorActivity?.type !== "thread.activity.append") return;
      assert.strictEqual(supervisorActivity.threadId, SUPERVISOR_ID);
      assert.deepStrictEqual(supervisorActivity.activity.payload, {
        threadId: WORKER_ID,
        supervisorThreadId: SUPERVISOR_ID,
        action: "resume",
        step: "Wire the API",
        idleMs: 11 * 60_000,
      });
    }),
  );

  it.effect("restarts a crashed thread without stamping an origin when hand-supervised", () =>
    Effect.gen(function* () {
      const fixture = yield* makeHarness({
        threads: [
          makeThread(WORKER_ID, {
            supervision: supervision({ supervisorThreadId: null }),
            latestTurn: latestTurn({ state: "error", completedAt: FIVE_MIN_AGO }),
          }),
        ],
      });
      const commands = yield* runSweep(fixture);
      assert.deepStrictEqual(
        commands.map((command) => command.type),
        ["thread.supervision.record", "thread.turn.start", "thread.activity.append"],
      );
      const [record, nudge] = commands;
      if (record?.type !== "thread.supervision.record" || nudge?.type !== "thread.turn.start") {
        assert.fail("unexpected command order");
      }
      assert.strictEqual(record.action, "restart");
      assert.strictEqual(record.step, null);
      assert.strictEqual(nudge.origin, undefined);
      assert.include(nudge.message.text, "ended in an error");
    }),
  );

  it.effect("holds and surfaces instead of restarting a second time", () =>
    Effect.gen(function* () {
      const fixture = yield* makeHarness({
        threads: [
          makeThread(SUPERVISOR_ID),
          makeThread(WORKER_ID, {
            supervision: supervision({
              step: "Wire the API",
              restartCount: 1,
              failureCount: 1,
              lastActionAt: "2026-09-03T11:50:00.000Z",
            }),
            latestTurn: latestTurn({
              turnId: TurnId.make("turn-2"),
              state: "error",
              requestedAt: "2026-09-03T11:50:00.000Z",
              startedAt: "2026-09-03T11:50:01.000Z",
              completedAt: FIVE_MIN_AGO,
            }),
          }),
        ],
        activities: [UNFINISHED_PLAN],
      });
      const commands = yield* runSweep(fixture);
      assert.deepStrictEqual(
        commands.map((command) => command.type),
        ["thread.supervision.record", "thread.activity.append", "thread.activity.append"],
      );
      const [record, workerActivity, supervisorActivity] = commands;
      if (record?.type !== "thread.supervision.record") return assert.fail("no record");
      assert.deepStrictEqual(
        { action: record.action, step: record.step, reason: record.reason },
        { action: "hold", step: "Wire the API", reason: "restart-limit" },
      );
      for (const activity of [workerActivity, supervisorActivity]) {
        if (activity?.type !== "thread.activity.append") return assert.fail("no activity");
        assert.strictEqual(activity.activity.kind, "supervision.hold");
        assert.strictEqual(activity.activity.tone, "error");
        assert.include(activity.activity.summary, "needs you");
      }
    }),
  );

  it.effect("does nothing further when the record is rejected as stale", () =>
    Effect.gen(function* () {
      const fixture = yield* makeHarness({
        threads: [makeThread(SUPERVISOR_ID), makeThread(WORKER_ID, { supervision: supervision() })],
        activities: [UNFINISHED_PLAN],
        rejectRecord: true,
      });
      const commands = yield* runSweep(fixture);
      assert.deepStrictEqual(
        commands.map((command) => command.type),
        ["thread.supervision.record"],
      );
    }),
  );
});
