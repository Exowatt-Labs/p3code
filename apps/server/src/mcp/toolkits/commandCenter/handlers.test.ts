import {
  ApprovalRequestId,
  AuthSessionId,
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
  type OrchestrationMessage,
  type OrchestrationProjectShell,
  type OrchestrationThread,
  type OrchestrationThreadActivity,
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

import { OrchestrationCommandInvariantError } from "../../../orchestration/Errors.ts";
import {
  OrchestrationEngineService,
  type OrchestrationEngineShape,
} from "../../../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../../../orchestration/Services/ProjectionSnapshotQuery.ts";
import {
  McpInvocationContext,
  type McpInvocationScope,
  type McpProviderSessionScope,
} from "../../McpInvocationContext.ts";
import {
  COMMAND_CENTER_LISTEN_MAX_MS,
  commandCenterHandlers,
  commandCenterListenSummary,
  commandCenterNormalizeAnswers,
  commandCenterThreadState,
  commandCenterThreadStatus,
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

function scope(overrides: Partial<McpProviderSessionScope> = {}): McpInvocationScope {
  return {
    principal: "provider-session",
    environmentId: EnvironmentId.make("environment-1"),
    threadId: RELAY_ID,
    providerSessionId: "session-1",
    providerInstanceId: ProviderInstanceId.make("phi"),
    capabilities: new Set(["command-center"]),
    issuedAt: 0,
    ...overrides,
  };
}

/** An outside agent holding a `t3 agent token` bearer session: no calling thread. */
function environmentSessionScope(): McpInvocationScope {
  return {
    principal: "environment-session",
    environmentId: EnvironmentId.make("environment-1"),
    threadId: null,
    sessionId: AuthSessionId.make("session-agent"),
    subject: "claude-code",
    capabilities: new Set(["command-center"]),
    issuedAt: 0,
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
  /** Request activities per thread, served by the detail read. */
  readonly activities?: Readonly<Record<string, ReadonlyArray<OrchestrationThreadActivity>>>;
  /** Messages per thread, served by the detail reads. */
  readonly messages?: Readonly<Record<string, ReadonlyArray<OrchestrationMessage>>>;
  readonly invocation?: McpInvocationScope;
  /** Commands the fake engine rejects instead of recording. */
  readonly dispatchFailure?: (command: OrchestrationCommand) => boolean;
}

function requestActivity(
  kind: string,
  requestId: string,
  payload: Record<string, unknown>,
  createdAt = NOW,
): OrchestrationThreadActivity {
  return {
    id: EventId.make(`activity-${kind}-${requestId}`),
    tone: "info",
    kind,
    summary: kind,
    payload: { requestId, ...payload },
    turnId: null,
    createdAt,
  };
}

const makeHarness = Effect.fn("makeCommandCenterHarness")(function* (options: HarnessOptions = {}) {
  const commands = yield* Ref.make<ReadonlyArray<OrchestrationCommand>>([]);
  const threads = yield* Ref.make<ReadonlyArray<OrchestrationThreadShell>>(
    options.threads ?? [makeThread(RELAY_ID), makeThread(WORKER_ID)],
  );
  const events = yield* Queue.unbounded<OrchestrationEvent>();
  const projectedSequence = yield* Ref.make(41);

  const dispatch: OrchestrationEngineShape["dispatch"] = (command) =>
    options.dispatchFailure?.(command)
      ? Effect.fail(
          new OrchestrationCommandInvariantError({
            commandType: command.type,
            detail: "rejected by the test harness",
          }),
        )
      : Ref.update(commands, (recorded) => [...recorded, command]).pipe(
          Effect.as({ sequence: 42 }),
        );

  const layer = Layer.mergeAll(
    Layer.mock(ProjectionSnapshotQuery)({
      getThreadShellById: (threadId) =>
        Ref.get(threads).pipe(
          Effect.map((all) => Option.fromNullishOr(all.find((thread) => thread.id === threadId))),
        ),
      getProjectShellById: (projectId) =>
        Effect.succeed(projectId === PROJECT_ID ? Option.some(PROJECT) : Option.none()),
      // The handlers only read `activities` and `messages` off the detail; the
      // rest of the thread is the shell.
      getThreadDetailById: (threadId) =>
        Ref.get(threads).pipe(
          Effect.map((all) => {
            const shell = all.find((thread) => thread.id === threadId);
            return shell === undefined
              ? Option.none()
              : Option.some({
                  ...shell,
                  activities: options.activities?.[threadId] ?? [],
                  messages: options.messages?.[threadId] ?? [],
                } as unknown as OrchestrationThread);
          }),
        ),
      getShellSnapshot: () =>
        Ref.get(threads).pipe(
          Effect.map((all) => ({
            snapshotSequence: 41,
            projects: [PROJECT],
            threads: all.filter((thread) => thread.archivedAt === null),
            updatedAt: NOW,
          })),
        ),
      getArchivedShellSnapshot: () =>
        Ref.get(threads).pipe(
          Effect.map((all) => ({
            snapshotSequence: 41,
            projects: [PROJECT],
            threads: all.filter((thread) => thread.archivedAt !== null),
            updatedAt: NOW,
          })),
        ),
      // One page of "turns": the first page hands out a cursor, the page read
      // with that cursor is the last.
      getThreadDetailSnapshot: (threadId, window) =>
        Ref.get(threads).pipe(
          Effect.map((all) => {
            const shell = all.find((thread) => thread.id === threadId);
            if (shell === undefined) return Option.none();
            const older = window?.beforeCursor !== undefined;
            return Option.some({
              snapshotSequence: 41,
              thread: {
                ...shell,
                activities: [],
                messages: (options.messages?.[threadId] ?? []).filter((message) =>
                  older ? message.turnId === null : message.turnId !== null,
                ),
              } as unknown as OrchestrationThread,
              page: {
                beforeCursor: older ? null : "cursor-older",
                hasMore: !older,
                snapshotSequence: 41,
              },
            });
          }),
        ),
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

describe("commandCenterListenSummary", () => {
  it("says the milestone, the thread, and only what the user must act on", () => {
    const status = (overrides: Partial<OrchestrationThreadShell>) =>
      commandCenterThreadStatus(makeThread(WORKER_ID, { title: "Update README", ...overrides }));
    assert.strictEqual(
      commandCenterListenSummary("finished", status({})),
      'finished — "Update README"',
    );
    assert.strictEqual(
      commandCenterListenSummary("needs-you", status({ hasPendingApprovals: true })),
      'needs-you — "Update README": waiting for an approval',
    );
    assert.strictEqual(
      commandCenterListenSummary("needs-you", status({ hasPendingUserInput: true })),
      'needs-you — "Update README": waiting for an answer',
    );
    assert.strictEqual(
      commandCenterListenSummary("needs-you", status({ hasActionableProposedPlan: true })),
      'needs-you — "Update README": has a plan to review',
    );
    assert.strictEqual(
      commandCenterListenSummary(
        "failed",
        status({
          session: {
            threadId: WORKER_ID,
            status: "error",
            providerName: "phi",
            runtimeMode: "full-access",
            activeTurnId: null,
            lastError: "boom",
            updatedAt: NOW,
          },
        }),
      ),
      'failed — "Update README": boom',
    );
    assert.strictEqual(
      commandCenterListenSummary(
        "timeout",
        status({ latestTurn: latestTurn({ state: "running", completedAt: null }) }),
      ),
      'timeout — "Update README": still running, no milestone yet',
    );
  });
});

describe("commandCenterNormalizeAnswers", () => {
  const request = {
    requestId: ApprovalRequestId.make("q"),
    kind: "question" as const,
    prompt: "Which fruit?\nHow many?",
    options: [],
    questionIds: ["Which fruit?", "count"],
  };
  it("keeps matching ids, matches names case-insensitively, and leaves the rest alone", () => {
    assert.deepStrictEqual(
      commandCenterNormalizeAnswers({ "Which fruit?": "Pear", Count: 3, other: 1 }, request),
      { "Which fruit?": "Pear", count: 3, other: 1 },
    );
  });
  it("lands any key on the only question", () => {
    assert.deepStrictEqual(
      commandCenterNormalizeAnswers(
        { fruit: "Pear" },
        { ...request, questionIds: ["Which fruit?"] },
      ),
      { "Which fruit?": "Pear" },
    );
  });
});

function message(
  id: string,
  role: OrchestrationMessage["role"],
  text: string,
  overrides: Partial<OrchestrationMessage> = {},
): OrchestrationMessage {
  return {
    id: MessageId.make(id),
    role,
    text,
    turnId: TurnId.make("turn-1"),
    streaming: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe("Command Center read tools", () => {
  it.effect("project_list names the projects with their default model", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const result = yield* commandCenterHandlers
        .project_list({})
        .pipe(Effect.provide(harness.layer));
      assert.deepStrictEqual(result.projects, [
        {
          projectId: PROJECT_ID,
          title: "Exowatt",
          workspaceRoot: "/workspace/exowatt",
          defaultModelSelection: PROJECT_MODEL,
          updatedAt: NOW,
        },
      ]);
    }),
  );

  it.effect("thread_list filters by state, newest first, and reads archived only on request", () =>
    Effect.gen(function* () {
      const ARCHIVED_ID = ThreadId.make("thread-archived");
      const harness = yield* makeHarness({
        threads: [
          makeThread(RELAY_ID, { updatedAt: "2026-09-03T11:00:00.000Z" }),
          makeThread(WORKER_ID, { hasPendingApprovals: true }),
          makeThread(ARCHIVED_ID, { archivedAt: NOW, updatedAt: "2026-09-03T13:00:00.000Z" }),
        ],
      });
      const all = yield* commandCenterHandlers.thread_list({}).pipe(Effect.provide(harness.layer));
      assert.deepStrictEqual(
        all.threads.map((thread) => [thread.threadId, thread.state]),
        [
          [WORKER_ID, "needs-you"],
          [RELAY_ID, "finished"],
        ],
      );
      assert.strictEqual(all.total, 2);

      const needsYou = yield* commandCenterHandlers
        .thread_list({ state: ["needs-you"], projectId: PROJECT_ID })
        .pipe(Effect.provide(harness.layer));
      assert.deepStrictEqual(
        needsYou.threads.map((thread) => thread.threadId),
        [WORKER_ID],
      );

      const archived = yield* commandCenterHandlers
        .thread_list({ state: ["archived"], limit: 1 })
        .pipe(Effect.provide(harness.layer));
      assert.deepStrictEqual(
        archived.threads.map((thread) => [thread.threadId, thread.state]),
        [[ARCHIVED_ID, "archived"]],
      );
      assert.strictEqual(archived.total, 1);
    }),
  );

  it.effect("thread_transcript pages through turns and bounds message length", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        messages: {
          [WORKER_ID]: [
            message("m-old", "user", "first request", { turnId: null }),
            message("m-user", "user", "ship it", { origin: { threadId: RELAY_ID } }),
            message("m-assistant", "assistant", "x".repeat(50)),
          ],
        },
      });
      const page = yield* commandCenterHandlers
        .thread_transcript({ threadId: WORKER_ID, maxChars: 10 })
        .pipe(Effect.provide(harness.layer));
      assert.strictEqual(page.title, "Release watcher");
      assert.deepStrictEqual(
        page.messages.map((entry) => [entry.messageId, entry.role, entry.text, entry.truncated]),
        [
          ["m-user", "user", "ship it", false],
          ["m-assistant", "assistant", "xxxxxxxxxx…", true],
        ],
      );
      assert.strictEqual(page.messages[0]?.originThreadId, RELAY_ID);
      assert.deepStrictEqual(page.page, { beforeCursor: "cursor-older", hasMore: true });

      const older = yield* commandCenterHandlers
        .thread_transcript({ threadId: WORKER_ID, beforeCursor: "cursor-older" })
        .pipe(Effect.provide(harness.layer));
      assert.deepStrictEqual(
        older.messages.map((entry) => entry.messageId),
        ["m-old"],
      );
      assert.deepStrictEqual(older.page, { beforeCursor: null, hasMore: false });

      const missing = yield* commandCenterHandlers
        .thread_transcript({ threadId: ThreadId.make("thread-missing") })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.strictEqual(missing.tool, "thread_transcript");
    }),
  );

  it.effect("thread_summaries returns the digests the thread already has", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        activities: {
          [WORKER_ID]: [
            {
              id: EventId.make("activity-task-1"),
              tone: "info",
              kind: "task.completed",
              summary: "Task completed",
              payload: {
                taskId: "task-1",
                status: "completed",
                title: "Explore the uploader",
                summary: "Found the retry gap in upload.ts",
                resultOrigin: "subagent-results",
                agentKind: "agent",
              },
              turnId: TurnId.make("turn-1"),
              createdAt: "2026-09-03T11:45:00.000Z",
            },
            {
              id: EventId.make("activity-task-2"),
              tone: "error",
              kind: "task.completed",
              summary: "Task failed",
              payload: { taskId: "task-2", status: "failed" },
              turnId: TurnId.make("turn-1"),
              createdAt: "2026-09-03T11:46:00.000Z",
            },
            {
              id: EventId.make("activity-log-1"),
              tone: "info",
              kind: "command-center.dispatched",
              summary: 'Dispatched "Fix uploader"',
              payload: { targetThreadId: "thread-fix", targetTitle: "Fix uploader" },
              turnId: null,
              createdAt: "2026-09-03T11:47:00.000Z",
            },
          ],
        },
        messages: {
          [WORKER_ID]: [
            message("m-user", "user", "look into the uploader"),
            message("message-1", "assistant", "The uploader drops files on flaky wifi."),
          ],
        },
      });
      const result = yield* commandCenterHandlers
        .thread_summaries({ threadId: WORKER_ID, maxChars: 20 })
        .pipe(Effect.provide(harness.layer));
      assert.strictEqual(result.state, "finished");
      assert.strictEqual(result.latestAssistantText, "The uploader drops f…");
      assert.isTrue(result.latestAssistantTruncated);
      // Newest first, digest bounded, provider result reports flagged.
      assert.deepStrictEqual(
        result.taskCompletions.map((task) => [
          task.taskId,
          task.status,
          task.resultOrigin,
          task.summary,
        ]),
        [
          ["task-2", "failed", null, null],
          ["task-1", "completed", "subagent-results", "Found the retry gap…"],
        ],
      );
      assert.deepStrictEqual(result.workLog, [
        {
          kind: "command-center.dispatched",
          summary: 'Dispatched "Fix uploader"',
          targetThreadId: ThreadId.make("thread-fix"),
          targetTitle: "Fix uploader",
          outcome: null,
          createdAt: "2026-09-03T11:47:00.000Z",
        },
      ]);
    }),
  );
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

  it.effect("thread_status lists what the thread is waiting on, in its own words", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        threads: [
          makeThread(RELAY_ID),
          makeThread(WORKER_ID, { hasPendingApprovals: true, hasPendingUserInput: true }),
        ],
        activities: {
          [WORKER_ID]: [
            requestActivity("approval.requested", "approval-old", { detail: "rm -rf build" }),
            requestActivity("approval.resolved", "approval-old", {}, "2026-09-03T12:00:01.000Z"),
            requestActivity(
              "approval.requested",
              "approval-1",
              { detail: "pnpm publish", options: [{ id: "once", label: "Allow once" }] },
              "2026-09-03T12:00:02.000Z",
            ),
            requestActivity(
              "user-input.requested",
              "question-1",
              {
                questions: [
                  {
                    id: "colour",
                    header: "Colour",
                    question: "Which colour do you prefer?",
                    options: [{ label: "Blue" }, { label: "Green" }],
                  },
                ],
              },
              "2026-09-03T12:00:03.000Z",
            ),
          ],
        },
      });
      const status = yield* commandCenterHandlers
        .thread_status({ threadId: WORKER_ID })
        .pipe(Effect.provide(harness.layer));
      assert.deepStrictEqual(status.pendingRequests, [
        {
          requestId: ApprovalRequestId.make("approval-1"),
          kind: "approval",
          prompt: "pnpm publish",
          options: ["Allow once"],
          questionIds: [],
        },
        {
          requestId: ApprovalRequestId.make("question-1"),
          kind: "question",
          prompt: "Which colour do you prefer?",
          options: ["Blue", "Green"],
          questionIds: ["colour"],
        },
      ]);
      assert.strictEqual(
        commandCenterListenSummary("needs-you", status),
        'needs-you — "Release watcher": waiting for an approval — pnpm publish (Allow once); Which colour do you prefer? (Blue / Green)',
      );
    }),
  );

  it.effect("thread_status skips the detail read when nothing is pending", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        activities: {
          [WORKER_ID]: [requestActivity("approval.requested", "approval-1", { detail: "x" })],
        },
      });
      const status = yield* commandCenterHandlers
        .thread_status({ threadId: WORKER_ID })
        .pipe(Effect.provide(harness.layer));
      // The shell says nothing is pending, so stale activities are not consulted.
      assert.deepStrictEqual(status.pendingRequests, []);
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

  it.effect("an environment session creates threads without an origin or a work log", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ invocation: environmentSessionScope() });
      // No calling thread to borrow a project from.
      const missing = yield* commandCenterHandlers
        .thread_create({ text: "do the thing" })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.include(missing.detail, "projectId is required");
      assert.deepStrictEqual(yield* recorded(harness.commands), []);

      const result = yield* commandCenterHandlers
        .thread_create({
          text: "do the thing",
          projectId: PROJECT_ID,
          runtimeMode: "approval-required",
        })
        .pipe(Effect.provide(harness.layer));
      const commands = yield* recorded(harness.commands);
      // thread.create + thread.turn.start, and no thread.activity.append: an
      // outside agent has no relay thread to log work on.
      assert.deepStrictEqual(
        commands.map((command) => command.type),
        ["thread.create", "thread.turn.start"],
      );
      const [create, turn] = commands;
      if (create?.type !== "thread.create" || turn?.type !== "thread.turn.start") {
        assert.fail("expected thread.create then thread.turn.start");
      }
      assert.strictEqual(create.threadId, result.threadId);
      assert.deepStrictEqual(create.modelSelection, PROJECT_MODEL);
      assert.strictEqual(create.runtimeMode, "approval-required");
      assert.isUndefined(create.origin);
      assert.isUndefined(turn.origin);
    }),
  );

  it.effect("an environment session forwards and supervises without a relay thread", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ invocation: environmentSessionScope() });
      yield* commandCenterHandlers
        .thread_forward({ threadId: WORKER_ID, text: "ship it" })
        .pipe(Effect.provide(harness.layer));
      yield* commandCenterHandlers
        .thread_supervise({ threadId: WORKER_ID })
        .pipe(Effect.provide(harness.layer));
      const commands = yield* recorded(harness.commands);
      assert.deepStrictEqual(
        commands.map((command) => command.type),
        ["thread.turn.start", "thread.supervision.set"],
      );
      const [turn, supervise] = commands;
      if (turn?.type !== "thread.turn.start" || supervise?.type !== "thread.supervision.set") {
        assert.fail("expected thread.turn.start then thread.supervision.set");
      }
      assert.isUndefined(turn.origin);
      assert.isNull(supervise.supervisorThreadId);
    }),
  );

  it.effect("thread_update maps each field onto its own orchestration command", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const nothing = yield* commandCenterHandlers
        .thread_update({ threadId: WORKER_ID })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.include(nothing.detail, "at least one");

      const result = yield* commandCenterHandlers
        .thread_update({
          threadId: WORKER_ID,
          title: "Release watcher v2",
          modelSelection: PROJECT_MODEL,
          runtimeMode: "approval-required",
          settled: true,
          archived: true,
        })
        .pipe(Effect.provide(harness.layer));
      assert.strictEqual(result.sequence, 42);
      const commands = yield* recorded(harness.commands);
      assert.deepStrictEqual(
        commands.map((command) => command.type),
        ["thread.meta.update", "thread.runtime-mode.set", "thread.settle", "thread.archive"],
      );
      const [meta, runtime] = commands;
      if (meta?.type !== "thread.meta.update" || runtime?.type !== "thread.runtime-mode.set") {
        assert.fail("expected thread.meta.update then thread.runtime-mode.set");
      }
      assert.strictEqual(meta.title, "Release watcher v2");
      assert.deepStrictEqual(meta.modelSelection, PROJECT_MODEL);
      assert.isUndefined(meta.regenerateTitle);
      assert.strictEqual(runtime.runtimeMode, "approval-required");

      yield* commandCenterHandlers
        .thread_update({ threadId: WORKER_ID, settled: false, archived: false })
        .pipe(Effect.provide(harness.layer));
      const [unsettle, unarchive] = (yield* recorded(harness.commands)).slice(4);
      assert.strictEqual(unsettle?.type, "thread.unsettle");
      assert.strictEqual(unarchive?.type, "thread.unarchive");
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

      const commands = (yield* recorded(harness.commands)).filter(
        (command) => command.type !== "thread.activity.append",
      );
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

  it.effect("thread_respond finds the one pending request when requestId is omitted", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        threads: [makeThread(RELAY_ID), makeThread(WORKER_ID, { hasPendingUserInput: true })],
        activities: {
          [WORKER_ID]: [
            requestActivity("user-input.requested", "question-1", {
              questions: [{ id: "colour", header: "Colour", question: "Which?", options: [] }],
            }),
          ],
        },
      });
      // The relay keyed its answer by a word of its own; the thread's question
      // id is what the provider callback needs.
      yield* commandCenterHandlers
        .thread_respond({ threadId: WORKER_ID, answers: { paint: "Green" } })
        .pipe(Effect.provide(harness.layer));
      const [command] = yield* recorded(harness.commands);
      if (command?.type !== "thread.user-input.respond") {
        assert.fail("expected a thread.user-input.respond command");
      }
      assert.strictEqual(command.requestId, ApprovalRequestId.make("question-1"));
      assert.deepStrictEqual(command.answers, { colour: "Green" });

      // No pending approval: an approval decision has nothing to land on.
      const none = yield* commandCenterHandlers
        .thread_respond({ threadId: WORKER_ID, decision: "accept" })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.include(none.detail, "no pending approval");
    }),
  );

  it.effect("thread_respond insists on requestId when several requests are open", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        threads: [makeThread(RELAY_ID), makeThread(WORKER_ID, { hasPendingApprovals: true })],
        activities: {
          [WORKER_ID]: [
            requestActivity("approval.requested", "approval-1", { detail: "a" }),
            requestActivity("approval.requested", "approval-2", { detail: "b" }),
          ],
        },
      });
      const error = yield* commandCenterHandlers
        .thread_respond({ threadId: WORKER_ID, decision: "accept" })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.include(error.detail, "approval-1");
      assert.include(error.detail, "approval-2");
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
      assert.strictEqual(
        result.summary,
        `needs-you — "${result.status.title}": waiting for an answer`,
      );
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

describe("Command Center work log", () => {
  const workLog = (commands: ReadonlyArray<OrchestrationCommand>) =>
    commands.flatMap((command) =>
      command.type === "thread.activity.append"
        ? [{ threadId: command.threadId, activity: command.activity }]
        : [],
    );

  it.effect("every mutation leaves one row on the relay thread naming the target", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const requestId = ApprovalRequestId.make("request-1");
      const created = yield* commandCenterHandlers
        .thread_create({ text: "Update the README" })
        .pipe(Effect.provide(harness.layer));
      yield* commandCenterHandlers
        .thread_forward({ threadId: WORKER_ID, text: "ship it" })
        .pipe(Effect.provide(harness.layer));
      yield* commandCenterHandlers
        .thread_respond({ threadId: WORKER_ID, requestId, decision: "accept" })
        .pipe(Effect.provide(harness.layer));
      yield* commandCenterHandlers
        .thread_supervise({ threadId: WORKER_ID })
        .pipe(Effect.provide(harness.layer));
      yield* commandCenterHandlers
        .thread_unsupervise({ threadId: WORKER_ID })
        .pipe(Effect.provide(harness.layer));

      const rows = workLog(yield* recorded(harness.commands));
      assert.deepStrictEqual(
        rows.map((row) => row.threadId),
        [RELAY_ID, RELAY_ID, RELAY_ID, RELAY_ID, RELAY_ID],
      );
      assert.deepStrictEqual(
        rows.map((row) => [row.activity.kind, row.activity.summary]),
        [
          ["command-center.dispatched", 'Dispatched "Update the README"'],
          ["command-center.forwarded", 'Forwarded to "Release watcher"'],
          ["command-center.responded", 'Relayed an approval decision to "Release watcher"'],
          ["command-center.supervising", 'Keeping "Release watcher" alive'],
          ["command-center.unsupervised", 'Stopped keeping "Release watcher" alive'],
        ],
      );
      const [dispatched, forwarded] = rows;
      assert.deepStrictEqual(dispatched?.activity.payload, {
        targetThreadId: created.threadId,
        targetTitle: "Update the README",
      });
      const forwardedPayload = forwarded?.activity.payload as Record<string, unknown>;
      assert.strictEqual(forwardedPayload.targetThreadId, WORKER_ID);
      assert.isString(forwardedPayload.messageId);
      for (const row of rows) {
        assert.strictEqual(row.activity.tone, "info");
        assert.isNull(row.activity.turnId);
      }
    }),
  );

  it.effect("a listener logs when it attaches and how it let go, paired by listenId", () =>
    Effect.gen(function* () {
      const running = makeThread(WORKER_ID, {
        latestTurn: latestTurn({ state: "running", completedAt: null }),
      });
      const harness = yield* makeHarness({ threads: [makeThread(RELAY_ID), running] });

      const fiber = yield* commandCenterHandlers
        .thread_listen({ threadId: WORKER_ID })
        .pipe(Effect.provide(harness.layer), Effect.forkChild);
      yield* TestClock.adjust(1_000);
      const attached = workLog(yield* recorded(harness.commands));
      assert.deepStrictEqual(
        attached.map((row) => row.activity.kind),
        ["command-center.listen.started"],
      );

      yield* Ref.set(harness.threads, [makeThread(RELAY_ID), makeThread(WORKER_ID)]);
      yield* Ref.set(harness.projectedSequence, 43);
      yield* Queue.offer(harness.events, threadEvent(43));
      yield* Fiber.join(fiber);

      const rows = workLog(yield* recorded(harness.commands));
      assert.deepStrictEqual(
        rows.map((row) => row.activity.kind),
        ["command-center.listen.started", "command-center.listen.ended"],
      );
      const [started, ended] = rows.map((row) => row.activity.payload as Record<string, unknown>);
      assert.isString(started?.listenId);
      assert.strictEqual(ended?.listenId, started?.listenId);
      assert.strictEqual(ended?.outcome, "finished");
      assert.strictEqual(rows[1]?.activity.summary, '"Release watcher" reached finished');
    }),
  );

  it.effect("a listener that is cut off logs `interrupted` so nothing looks watched forever", () =>
    Effect.gen(function* () {
      const running = makeThread(WORKER_ID, {
        latestTurn: latestTurn({ state: "running", completedAt: null }),
      });
      const harness = yield* makeHarness({ threads: [makeThread(RELAY_ID), running] });
      const fiber = yield* commandCenterHandlers
        .thread_listen({ threadId: WORKER_ID })
        .pipe(Effect.provide(harness.layer), Effect.forkChild);
      yield* TestClock.adjust(1_000);
      yield* Fiber.interrupt(fiber);

      const rows = workLog(yield* recorded(harness.commands));
      assert.deepStrictEqual(
        rows.map((row) => [row.activity.kind, row.activity.summary]),
        [
          ["command-center.listen.started", 'Listening to "Release watcher"'],
          ["command-center.listen.ended", 'Stopped listening to "Release watcher"'],
        ],
      );
      const ended = rows[1]?.activity.payload as Record<string, unknown> | undefined;
      assert.strictEqual(ended?.outcome, "interrupted");
    }),
  );

  it.effect("a work-log failure never fails the relay's own request", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        dispatchFailure: (command) => command.type === "thread.activity.append",
      });
      const result = yield* commandCenterHandlers
        .thread_forward({ threadId: WORKER_ID, text: "ship it" })
        .pipe(Effect.provide(harness.layer));
      assert.strictEqual(result.threadId, WORKER_ID);
    }),
  );
});
