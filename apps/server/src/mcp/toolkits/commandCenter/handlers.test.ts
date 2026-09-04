import {
  ApprovalRequestId,
  DEFAULT_THREAD_SUPERVISION_POLICY,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type CommandCenterToolError,
  type OrchestrationCommand,
  type OrchestrationEvent,
  type OrchestrationLatestTurn,
  type OrchestrationProjectShell,
  type OrchestrationThreadShell,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";

import {
  OrchestrationEngineService,
  type OrchestrationEngineShape,
} from "../../../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { McpInvocationContext, type McpInvocationScope } from "../../McpInvocationContext.ts";
import {
  COMMAND_CENTER_LISTEN_MAX_MS,
  commandCenterHandlers,
  commandCenterThreadState,
  deriveThreadTitle,
} from "./handlers.ts";

const PROJECT_ID = ProjectId.make("project-1");
const RELAY_ID = ThreadId.make("thread-command-center");
const WORKER_ID = ThreadId.make("thread-worker");
const NOW = "2026-09-03T12:00:00.000Z";

const PROJECT_MODEL = { instanceId: ProviderInstanceId.make("phi"), model: "opus" };
const PROJECT: OrchestrationProjectShell = {
  id: PROJECT_ID,
  title: "Exowatt",
  workspaceRoot: "/workspace/exowatt",
  defaultModelSelection: PROJECT_MODEL,
  scripts: [],
  createdAt: NOW,
  updatedAt: NOW,
};

function latestTurn(overrides: Partial<OrchestrationLatestTurn> = {}): OrchestrationLatestTurn {
  return {
    turnId: TurnId.make("turn-1"),
    state: "completed",
    requestedAt: "2026-09-03T11:40:00.000Z",
    startedAt: "2026-09-03T11:40:01.000Z",
    completedAt: "2026-09-03T11:50:00.000Z",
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
    title: id === RELAY_ID ? "Command Center" : "Release watcher",
    modelSelection: { instanceId: ProviderInstanceId.make("phi"), model: "luna" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    latestTurn: latestTurn(),
    createdAt: "2026-09-03T11:00:00.000Z",
    updatedAt: NOW,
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

function scope(overrides: Partial<McpInvocationScope> = {}): McpInvocationScope {
  return {
    environmentId: EnvironmentId.make("environment-1"),
    threadId: RELAY_ID,
    providerSessionId: "session-1",
    providerInstanceId: ProviderInstanceId.make("phi"),
    capabilities: new Set(["command-center"]),
    issuedAt: 0,
    ...overrides,
  };
}

function threadEvent(sequence: number): OrchestrationEvent {
  return {
    type: "thread.meta-updated",
    sequence,
    eventId: EventId.make(`evt-${sequence}`),
    aggregateKind: "thread",
    aggregateId: WORKER_ID,
    occurredAt: NOW,
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    payload: { threadId: WORKER_ID, updatedAt: NOW },
  };
}

interface HarnessOptions {
  readonly threads?: ReadonlyArray<OrchestrationThreadShell>;
  readonly invocation?: McpInvocationScope;
}

const makeHarness = Effect.fn("makeCommandCenterHarness")(function* (options: HarnessOptions = {}) {
  const commands = yield* Ref.make<ReadonlyArray<OrchestrationCommand>>([]);
  const threads = yield* Ref.make<ReadonlyArray<OrchestrationThreadShell>>(
    options.threads ?? [makeThread(RELAY_ID), makeThread(WORKER_ID)],
  );
  const events = yield* Queue.unbounded<OrchestrationEvent>();
  const projectedSequence = yield* Ref.make(41);

  const dispatch: OrchestrationEngineShape["dispatch"] = (command) =>
    Ref.update(commands, (recorded) => [...recorded, command]).pipe(Effect.as({ sequence: 42 }));

  const layer = Layer.mergeAll(
    Layer.mock(ProjectionSnapshotQuery)({
      getThreadShellById: (threadId) =>
        Ref.get(threads).pipe(
          Effect.map((all) => Option.fromNullishOr(all.find((thread) => thread.id === threadId))),
        ),
      getProjectShellById: (projectId) =>
        Effect.succeed(projectId === PROJECT_ID ? Option.some(PROJECT) : Option.none()),
      getSnapshotSequence: () =>
        Ref.get(projectedSequence).pipe(Effect.map((snapshotSequence) => ({ snapshotSequence }))),
    }),
    Layer.mock(OrchestrationEngineService)({
      readEvents: () => Stream.empty,
      dispatch,
      streamDomainEvents: Stream.fromQueue(events),
      latestSequence: Effect.succeed(41),
    }),
    Layer.succeed(McpInvocationContext, options.invocation ?? scope()),
  );

  return { commands, threads, events, projectedSequence, layer };
});

const recorded = (commands: Ref.Ref<ReadonlyArray<OrchestrationCommand>>) => Ref.get(commands);

describe("commandCenterThreadState", () => {
  it("classifies a thread from the relay's point of view", () => {
    assert.strictEqual(commandCenterThreadState(makeThread(WORKER_ID)), "finished");
    assert.strictEqual(
      commandCenterThreadState(makeThread(WORKER_ID, { latestTurn: null })),
      "idle",
    );
    assert.strictEqual(
      commandCenterThreadState(
        makeThread(WORKER_ID, { latestTurn: latestTurn({ state: "running", completedAt: null }) }),
      ),
      "running",
    );
    assert.strictEqual(
      commandCenterThreadState(makeThread(WORKER_ID, { hasPendingApprovals: true })),
      "needs-you",
    );
    assert.strictEqual(
      commandCenterThreadState(makeThread(WORKER_ID, { hasActionableProposedPlan: true })),
      "needs-you",
    );
    assert.strictEqual(
      commandCenterThreadState(
        makeThread(WORKER_ID, { latestTurn: latestTurn({ state: "error" }) }),
      ),
      "failed",
    );
    assert.strictEqual(
      commandCenterThreadState(
        makeThread(WORKER_ID, {
          supervision: {
            supervisorThreadId: RELAY_ID,
            policy: DEFAULT_THREAD_SUPERVISION_POLICY,
            step: "2/3 Ship",
            failureCount: 3,
            restartCount: 1,
            hold: { reason: "3 failures on the same step", step: "2/3 Ship", heldAt: NOW },
            lastActionAt: NOW,
            updatedAt: NOW,
          },
        }),
      ),
      "failed",
    );
    assert.strictEqual(
      commandCenterThreadState(makeThread(WORKER_ID, { archivedAt: NOW })),
      "archived",
    );
  });

  it("ranks needing the user above a running session", () => {
    // A question asked mid-turn is still a milestone: the thread is stuck on
    // the human, not working.
    assert.strictEqual(
      commandCenterThreadState(
        makeThread(WORKER_ID, {
          hasPendingUserInput: true,
          latestTurn: latestTurn({ state: "running", completedAt: null }),
        }),
      ),
      "needs-you",
    );
  });
});

describe("deriveThreadTitle", () => {
  it("uses the first non-empty line, trimmed to a sidebar-sized title", () => {
    assert.strictEqual(
      deriveThreadTitle("\n\n  Fix the login bug  \nmore detail"),
      "Fix the login bug",
    );
    assert.strictEqual(deriveThreadTitle("   "), "New thread");
    const long = "x".repeat(200);
    const title = deriveThreadTitle(long);
    assert.strictEqual(title.length, 80);
    assert.isTrue(title.endsWith("…"));
  });
});

describe("Command Center toolkit handlers", () => {
  it.effect("refuses every tool without the command-center capability", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        invocation: scope({ capabilities: new Set(["preview"]) }),
      });
      const error = yield* commandCenterHandlers
        .thread_status({ threadId: WORKER_ID })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.strictEqual(error._tag, "CommandCenterToolError");
      assert.strictEqual(error.tool, "thread_status");
      assert.include(error.detail, "command-center");
      assert.deepStrictEqual(yield* recorded(harness.commands), []);
    }),
  );

  it.effect("thread_status projects the shell into a compact status", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        threads: [makeThread(RELAY_ID), makeThread(WORKER_ID, { hasPendingApprovals: true })],
      });
      const status = yield* commandCenterHandlers
        .thread_status({ threadId: WORKER_ID })
        .pipe(Effect.provide(harness.layer));
      assert.strictEqual(status.state, "needs-you");
      assert.strictEqual(status.title, "Release watcher");
      assert.isTrue(status.hasPendingApprovals);
      assert.strictEqual(status.supervision, null);
    }),
  );

  it.effect("thread_status fails cleanly for an unknown thread", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const error = yield* commandCenterHandlers
        .thread_status({ threadId: ThreadId.make("thread-missing") })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.strictEqual(error.threadId, "thread-missing");
      assert.include(error.detail, "not found");
    }),
  );

  it.effect("thread_forward starts a user turn on the target with the relay as origin", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        threads: [
          makeThread(RELAY_ID),
          makeThread(WORKER_ID, { runtimeMode: "approval-required", interactionMode: "plan" }),
        ],
      });
      const result = yield* commandCenterHandlers
        .thread_forward({ threadId: WORKER_ID, text: "  ship it, but run the tests first  " })
        .pipe(Effect.provide(harness.layer));
      assert.strictEqual(result.threadId, WORKER_ID);
      assert.strictEqual(result.sequence, 42);

      const [command] = yield* recorded(harness.commands);
      assert.isDefined(command);
      assert.strictEqual(command.type, "thread.turn.start");
      if (command.type !== "thread.turn.start") return;
      assert.strictEqual(command.threadId, WORKER_ID);
      assert.strictEqual(command.message.messageId, result.messageId);
      // Verbatim: the relay never edits the user's words.
      assert.strictEqual(command.message.text, "  ship it, but run the tests first  ");
      assert.deepStrictEqual(command.message.attachments, []);
      assert.strictEqual(command.runtimeMode, "approval-required");
      assert.strictEqual(command.interactionMode, "plan");
      assert.deepStrictEqual(command.origin, { threadId: RELAY_ID });
      assert.isUndefined(command.bootstrap);
    }),
  );

  it.effect("thread_forward refuses to talk to itself", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const error = yield* commandCenterHandlers
        .thread_forward({ threadId: RELAY_ID, text: "hello" })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.include(error.detail, "itself");
      assert.deepStrictEqual(yield* recorded(harness.commands), []);
    }),
  );

  it.effect("thread_create creates the thread, then starts its first turn", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const result = yield* commandCenterHandlers
        .thread_create({ text: "Add a retry to the uploader\n\nIt drops files on flaky wifi." })
        .pipe(Effect.provide(harness.layer));
      assert.strictEqual(result.title, "Add a retry to the uploader");
      assert.notStrictEqual(result.threadId, RELAY_ID);

      // The engine does not expand `bootstrap` (the WebSocket layer does), so
      // the handler must issue thread.create itself before the turn.
      const [create, turn] = yield* recorded(harness.commands);
      if (create?.type !== "thread.create") {
        assert.fail("expected a thread.create command first");
      }
      if (turn?.type !== "thread.turn.start") {
        assert.fail("expected a thread.turn.start command second");
      }
      assert.strictEqual(create.threadId, result.threadId);
      assert.strictEqual(create.projectId, PROJECT_ID);
      assert.strictEqual(create.title, "Add a retry to the uploader");
      // The relay runs Luna; workers get the project default, never the relay's model.
      assert.deepStrictEqual(create.modelSelection, PROJECT_MODEL);
      assert.strictEqual(create.runtimeMode, "full-access");
      assert.deepStrictEqual(create.origin, { threadId: RELAY_ID });

      assert.strictEqual(turn.threadId, result.threadId);
      assert.strictEqual(
        turn.message.text,
        "Add a retry to the uploader\n\nIt drops files on flaky wifi.",
      );
      assert.deepStrictEqual(turn.modelSelection, PROJECT_MODEL);
      assert.deepStrictEqual(turn.origin, { threadId: RELAY_ID });
      assert.isUndefined(turn.bootstrap);
    }),
  );

  it.effect("thread_create honours an explicit title and rejects an unknown project", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const result = yield* commandCenterHandlers
        .thread_create({ text: "do the thing", title: "Thing" })
        .pipe(Effect.provide(harness.layer));
      assert.strictEqual(result.title, "Thing");

      const error = yield* commandCenterHandlers
        .thread_create({ text: "do the thing", projectId: ProjectId.make("project-missing") })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.include(error.detail, "project-missing");
    }),
  );

  it.effect("thread_respond relays an approval decision or user-input answers", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const requestId = ApprovalRequestId.make("request-1");
      yield* commandCenterHandlers
        .thread_respond({ threadId: WORKER_ID, requestId, decision: "accept" })
        .pipe(Effect.provide(harness.layer));
      yield* commandCenterHandlers
        .thread_respond({ threadId: WORKER_ID, requestId, answers: { q1: "blue" } })
        .pipe(Effect.provide(harness.layer));

      const commands = yield* recorded(harness.commands);
      assert.deepStrictEqual(
        commands.map((command) => command.type),
        ["thread.approval.respond", "thread.user-input.respond"],
      );
      const [approval, userInput] = commands;
      if (approval?.type === "thread.approval.respond") {
        assert.strictEqual(approval.requestId, requestId);
        assert.strictEqual(approval.decision, "accept");
      }
      if (userInput?.type === "thread.user-input.respond") {
        assert.deepStrictEqual(userInput.answers, { q1: "blue" });
      }
    }),
  );

  it.effect("thread_respond needs exactly one of decision or answers", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const requestId = ApprovalRequestId.make("request-1");
      const neither = yield* commandCenterHandlers
        .thread_respond({ threadId: WORKER_ID, requestId })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      const both = yield* commandCenterHandlers
        .thread_respond({ threadId: WORKER_ID, requestId, decision: "decline", answers: {} })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.include(neither.detail, "decision");
      assert.include(both.detail, "not both");
      assert.deepStrictEqual(yield* recorded(harness.commands), []);
    }),
  );

  it.effect("thread_supervise sets supervision with the relay as supervisor", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* commandCenterHandlers
        .thread_supervise({ threadId: WORKER_ID, policy: { idleThresholdMs: 60_000 } })
        .pipe(Effect.provide(harness.layer));
      const [command] = yield* recorded(harness.commands);
      assert.strictEqual(command?.type, "thread.supervision.set");
      if (command?.type !== "thread.supervision.set") return;
      assert.deepStrictEqual(command, {
        type: "thread.supervision.set",
        commandId: command.commandId,
        threadId: WORKER_ID,
        supervisorThreadId: RELAY_ID,
        policy: { idleThresholdMs: 60_000 },
      });

      const self = yield* commandCenterHandlers
        .thread_supervise({ threadId: RELAY_ID })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.include(self.detail, "itself");
    }),
  );

  it.effect("thread_release re-sends the current policy to clear a hold", () =>
    Effect.gen(function* () {
      const policy = { ...DEFAULT_THREAD_SUPERVISION_POLICY, maxFailuresPerStep: 5 };
      const harness = yield* makeHarness({
        threads: [
          makeThread(RELAY_ID),
          makeThread(WORKER_ID, {
            supervision: {
              supervisorThreadId: null,
              policy,
              step: "2/3 Ship",
              failureCount: 5,
              restartCount: 1,
              hold: { reason: "gave up", step: "2/3 Ship", heldAt: NOW },
              lastActionAt: NOW,
              updatedAt: NOW,
            },
          }),
        ],
      });
      yield* commandCenterHandlers
        .thread_release({ threadId: WORKER_ID })
        .pipe(Effect.provide(harness.layer));
      const [command] = yield* recorded(harness.commands);
      assert.strictEqual(command?.type, "thread.supervision.set");
      if (command?.type !== "thread.supervision.set") return;
      assert.deepStrictEqual(command.policy, policy);
      // Hand-set supervision stays hand-set; releasing does not adopt it.
      assert.strictEqual(command.supervisorThreadId, RELAY_ID);
    }),
  );

  it.effect("thread_release refuses an unsupervised thread; thread_unsupervise clears", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const error = yield* commandCenterHandlers
        .thread_release({ threadId: WORKER_ID })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.include(error.detail, "not supervised");

      yield* commandCenterHandlers
        .thread_unsupervise({ threadId: WORKER_ID })
        .pipe(Effect.provide(harness.layer));
      const [command] = yield* recorded(harness.commands);
      assert.strictEqual(command?.type, "thread.supervision.clear");
    }),
  );

  it.effect("thread_listen returns at once when the thread is already at a milestone", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        threads: [makeThread(RELAY_ID), makeThread(WORKER_ID, { hasPendingUserInput: true })],
      });
      const result = yield* commandCenterHandlers
        .thread_listen({ threadId: WORKER_ID })
        .pipe(Effect.provide(harness.layer));
      assert.strictEqual(result.milestone, "needs-you");
      assert.strictEqual(result.status.state, "needs-you");
      assert.strictEqual(result.waitedMs, 0);
    }),
  );

  it.effect("thread_listen stays attached until an event moves the thread to a milestone", () =>
    Effect.gen(function* () {
      const running = makeThread(WORKER_ID, {
        latestTurn: latestTurn({ state: "running", completedAt: null }),
      });
      const harness = yield* makeHarness({ threads: [makeThread(RELAY_ID), running] });

      const fiber = yield* commandCenterHandlers
        .thread_listen({ threadId: WORKER_ID })
        .pipe(Effect.provide(harness.layer), Effect.forkChild);

      // Unrelated churn and safety polls do not wake the listener.
      yield* TestClock.adjust(45_000);
      yield* Ref.set(harness.projectedSequence, 42);
      yield* Queue.offer(harness.events, threadEvent(42));
      yield* TestClock.adjust(1_000);
      assert.isUndefined(fiber.pollUnsafe());

      // The turn completes: the projection catches up, the event lands.
      yield* Ref.set(harness.threads, [makeThread(RELAY_ID), makeThread(WORKER_ID)]);
      yield* Ref.set(harness.projectedSequence, 43);
      yield* Queue.offer(harness.events, threadEvent(43));

      const result = yield* Fiber.join(fiber);
      assert.strictEqual(result.milestone, "finished");
      assert.strictEqual(result.status.state, "finished");
      assert.strictEqual(result.waitedMs, 46_000);
    }),
  );

  it.effect("thread_listen returns `timeout` so the caller can re-attach", () =>
    Effect.gen(function* () {
      const running = makeThread(WORKER_ID, {
        latestTurn: latestTurn({ state: "running", completedAt: null }),
      });
      const harness = yield* makeHarness({ threads: [makeThread(RELAY_ID), running] });

      const fiber = yield* commandCenterHandlers
        .thread_listen({ threadId: WORKER_ID, timeoutMs: 90_000 })
        .pipe(Effect.provide(harness.layer), Effect.forkChild);
      yield* TestClock.adjust(90_000);

      const result = yield* Fiber.join(fiber);
      assert.strictEqual(result.milestone, "timeout");
      assert.strictEqual(result.status.state, "running");
      assert.strictEqual(result.waitedMs, 90_000);
    }),
  );

  it.effect("thread_listen caps the wait at the server maximum", () =>
    Effect.gen(function* () {
      const running = makeThread(WORKER_ID, {
        latestTurn: latestTurn({ state: "running", completedAt: null }),
      });
      const harness = yield* makeHarness({ threads: [makeThread(RELAY_ID), running] });
      const fiber = yield* commandCenterHandlers
        .thread_listen({ threadId: WORKER_ID, timeoutMs: COMMAND_CENTER_LISTEN_MAX_MS * 10 })
        .pipe(Effect.provide(harness.layer), Effect.forkChild);
      yield* TestClock.adjust(COMMAND_CENTER_LISTEN_MAX_MS);
      const result = yield* Fiber.join(fiber);
      assert.strictEqual(result.milestone, "timeout");
      assert.strictEqual(result.waitedMs, COMMAND_CENTER_LISTEN_MAX_MS);
    }),
  );

  it.effect("thread_listen surfaces a thread that disappears as a tool error", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ threads: [makeThread(RELAY_ID)] });
      const error: CommandCenterToolError = yield* commandCenterHandlers
        .thread_listen({ threadId: WORKER_ID })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.strictEqual(error.tool, "thread_listen");
    }),
  );
});
