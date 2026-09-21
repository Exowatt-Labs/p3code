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
  type ThreadsToolError,
  type ThreadsSummariesResult,
  type ThreadsSummariesToolResult,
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

import { CheckpointDiffQuery } from "../../../checkpointing/CheckpointDiffQuery.ts";
import { OrchestrationCommandInvariantError } from "../../../orchestration/Errors.ts";
import { WorkspacePaths, WorkspaceRootNotExistsError } from "../../../workspace/WorkspacePaths.ts";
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
  THREADS_LISTEN_MAX_MS,
  threadsDiffRange,
  threadsHandlers,
  threadsListenSummary,
  threadsNormalizeAnswers,
  threadsThreadDetail,
  threadsThreadSettled,
  threadsThreadState,
  threadsThreadStatus,
  deriveThreadTitle,
} from "./handlers.ts";

const PROJECT_ID = ProjectId.make("project-1");
const RELAY_ID = ThreadId.make("thread-command-center");
const WORKER_ID = ThreadId.make("thread-worker");
const NOW = "2026-09-03T12:00:00.000Z";

const PROJECT_MODEL = { instanceId: ProviderInstanceId.make("phi"), model: "opus" };

function singleSummary(result: ThreadsSummariesToolResult): ThreadsSummariesResult {
  if ("summaries" in result) throw new Error("expected a single thread summary");
  return result;
}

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
    title: id === RELAY_ID ? "Threads" : "Release watcher",
    modelSelection: { instanceId: ProviderInstanceId.make("phi"), model: "luna" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    pullRequests: [],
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
  /** Patch text the fake checkpoint store returns for either diff read. */
  readonly diff?: string;
  /** Workspace roots the fake normalizer refuses, as the real one refuses a missing directory. */
  readonly missingWorkspaceRoots?: ReadonlyArray<string>;
}

/** One `CheckpointDiffQuery` call, so a test can assert the resolved range. */
interface RecordedDiffCall {
  readonly kind: "turn" | "full-thread";
  readonly threadId: ThreadId;
  readonly fromTurnCount: number | null;
  readonly toTurnCount: number;
  readonly ignoreWhitespace: boolean | undefined;
}

/** One `WorkspacePaths.normalizeWorkspaceRoot` call. */
interface RecordedWorkspaceRootCall {
  readonly workspaceRoot: string;
  readonly createIfMissing: boolean | undefined;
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

const makeHarness = Effect.fn("makeThreadsHarness")(function* (options: HarnessOptions = {}) {
  const commands = yield* Ref.make<ReadonlyArray<OrchestrationCommand>>([]);
  const threads = yield* Ref.make<ReadonlyArray<OrchestrationThreadShell>>(
    options.threads ?? [makeThread(RELAY_ID), makeThread(WORKER_ID)],
  );
  const events = yield* Queue.unbounded<OrchestrationEvent>();
  const projectedSequence = yield* Ref.make(41);
  const diffCalls = yield* Ref.make<ReadonlyArray<RecordedDiffCall>>([]);
  const searchCalls = yield* Ref.make<
    ReadonlyArray<{ readonly query: string; readonly limit: number | undefined }>
  >([]);
  const workspaceRootCalls = yield* Ref.make<ReadonlyArray<RecordedWorkspaceRootCall>>([]);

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
      searchThreads: (input) =>
        Ref.update(searchCalls, (calls) => [
          ...calls,
          { query: input.query, limit: input.limit },
        ]).pipe(
          Effect.as({
            matches: [
              {
                threadId: WORKER_ID,
                projectId: PROJECT_ID,
                source: "user" as const,
                snippet: `…add a ${input.query} to the uploader…`,
                messageCreatedAt: NOW,
              },
            ],
          }),
        ),
    }),
    Layer.mock(OrchestrationEngineService)({
      readEvents: () => Stream.empty,
      dispatch,
      streamDomainEvents: Stream.fromQueue(events),
      latestSequence: Effect.succeed(41),
    }),
    Layer.mock(CheckpointDiffQuery)({
      getTurnDiff: (input) =>
        Ref.update(diffCalls, (calls) => [
          ...calls,
          {
            kind: "turn" as const,
            threadId: input.threadId,
            fromTurnCount: input.fromTurnCount,
            toTurnCount: input.toTurnCount,
            ignoreWhitespace: input.ignoreWhitespace,
          },
        ]).pipe(
          Effect.as({
            threadId: input.threadId,
            fromTurnCount: input.fromTurnCount,
            toTurnCount: input.toTurnCount,
            diff: options.diff ?? "",
          }),
        ),
      getFullThreadDiff: (input) =>
        Ref.update(diffCalls, (calls) => [
          ...calls,
          {
            kind: "full-thread" as const,
            threadId: input.threadId,
            fromTurnCount: null,
            toTurnCount: input.toTurnCount,
            ignoreWhitespace: input.ignoreWhitespace,
          },
        ]).pipe(
          Effect.as({
            threadId: input.threadId,
            fromTurnCount: 0,
            toTurnCount: input.toTurnCount,
            diff: options.diff ?? "",
          }),
        ),
    }),
    // Stands in for the real normalizer: strips a trailing slash and refuses a
    // root that does not exist, the way a missing directory is refused.
    Layer.mock(WorkspacePaths)({
      normalizeWorkspaceRoot: (workspaceRoot, normalizeOptions) =>
        Ref.update(workspaceRootCalls, (calls) => [
          ...calls,
          { workspaceRoot, createIfMissing: normalizeOptions?.createIfMissing },
        ]).pipe(
          Effect.andThen(() =>
            (options.missingWorkspaceRoots ?? []).includes(workspaceRoot) &&
            normalizeOptions?.createIfMissing !== true
              ? Effect.fail(
                  new WorkspaceRootNotExistsError({
                    workspaceRoot,
                    normalizedWorkspaceRoot: workspaceRoot,
                  }),
                )
              : Effect.succeed(workspaceRoot.replace(/\/+$/, "")),
          ),
        ),
    }),
    Layer.succeed(McpInvocationContext, options.invocation ?? scope()),
  );

  return {
    commands,
    threads,
    events,
    projectedSequence,
    diffCalls,
    searchCalls,
    workspaceRootCalls,
    layer,
  };
});

const recorded = (commands: Ref.Ref<ReadonlyArray<OrchestrationCommand>>) => Ref.get(commands);

describe("threadsThreadState", () => {
  it("classifies a thread from the relay's point of view", () => {
    assert.strictEqual(threadsThreadState(makeThread(WORKER_ID)), "finished");
    assert.strictEqual(threadsThreadState(makeThread(WORKER_ID, { latestTurn: null })), "idle");
    assert.strictEqual(
      threadsThreadState(
        makeThread(WORKER_ID, { latestTurn: latestTurn({ state: "running", completedAt: null }) }),
      ),
      "running",
    );
    assert.strictEqual(
      threadsThreadState(makeThread(WORKER_ID, { hasPendingApprovals: true })),
      "needs-you",
    );
    assert.strictEqual(
      threadsThreadState(makeThread(WORKER_ID, { hasActionableProposedPlan: true })),
      "needs-you",
    );
    assert.strictEqual(
      threadsThreadState(makeThread(WORKER_ID, { latestTurn: latestTurn({ state: "error" }) })),
      "failed",
    );
    assert.strictEqual(
      threadsThreadState(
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
    assert.strictEqual(threadsThreadState(makeThread(WORKER_ID, { archivedAt: NOW })), "archived");
  });

  it("ranks needing the user above a running session", () => {
    // A question asked mid-turn is still a milestone: the thread is stuck on
    // the human, not working.
    assert.strictEqual(
      threadsThreadState(
        makeThread(WORKER_ID, {
          hasPendingUserInput: true,
          latestTurn: latestTurn({ state: "running", completedAt: null }),
        }),
      ),
      "needs-you",
    );
  });
});

describe("threadsThreadSettled", () => {
  it("mirrors the sidebar's settled shelf rule", () => {
    assert.isFalse(threadsThreadSettled(makeThread(WORKER_ID)));
    assert.isTrue(
      threadsThreadSettled(makeThread(WORKER_ID, { settledOverride: "settled", settledAt: NOW })),
    );
    // An explicit settle counts even before the stamp lands.
    assert.isTrue(threadsThreadSettled(makeThread(WORKER_ID, { settledOverride: "settled" })));
    // Auto-settled: a stamp with no override still settles the thread.
    assert.isTrue(threadsThreadSettled(makeThread(WORKER_ID, { settledAt: NOW })));
    // An explicit un-settle wins over a stale stamp.
    assert.isFalse(
      threadsThreadSettled(makeThread(WORKER_ID, { settledOverride: "active", settledAt: NOW })),
    );
    assert.isFalse(threadsThreadSettled(makeThread(WORKER_ID, { settledOverride: "active" })));
  });

  it("is what thread_status reports as `settled`", () => {
    const status = threadsThreadStatus(makeThread(WORKER_ID, { settledAt: NOW }));
    assert.isTrue(status.settled);
    assert.strictEqual(status.settledAt, NOW);
    assert.strictEqual(status.settledOverride, null);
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

describe("threadsListenSummary", () => {
  it("says the milestone, the thread, and only what the user must act on", () => {
    const status = (overrides: Partial<OrchestrationThreadShell>) =>
      threadsThreadStatus(makeThread(WORKER_ID, { title: "Update README", ...overrides }));
    assert.strictEqual(threadsListenSummary("finished", status({})), 'finished — "Update README"');
    assert.strictEqual(
      threadsListenSummary("needs-you", status({ hasPendingApprovals: true })),
      'needs-you — "Update README": waiting for an approval',
    );
    assert.strictEqual(
      threadsListenSummary("needs-you", status({ hasPendingUserInput: true })),
      'needs-you — "Update README": waiting for an answer',
    );
    assert.strictEqual(
      threadsListenSummary("needs-you", status({ hasActionableProposedPlan: true })),
      'needs-you — "Update README": has a plan to review',
    );
    assert.strictEqual(
      threadsListenSummary(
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
      threadsListenSummary(
        "timeout",
        status({ latestTurn: latestTurn({ state: "running", completedAt: null }) }),
      ),
      'timeout — "Update README": still running, no milestone yet',
    );
  });
});

describe("threadsNormalizeAnswers", () => {
  const request = {
    requestId: ApprovalRequestId.make("q"),
    kind: "question" as const,
    prompt: "Which fruit?\nHow many?",
    options: [],
    questionIds: ["Which fruit?", "count"],
  };
  it("keeps matching ids, matches names case-insensitively, and leaves the rest alone", () => {
    assert.deepStrictEqual(
      threadsNormalizeAnswers({ "Which fruit?": "Pear", Count: 3, other: 1 }, request),
      { "Which fruit?": "Pear", count: 3, other: 1 },
    );
  });
  it("lands any key on the only question", () => {
    assert.deepStrictEqual(
      threadsNormalizeAnswers({ fruit: "Pear" }, { ...request, questionIds: ["Which fruit?"] }),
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

describe("Threads read tools", () => {
  it.effect("project_list names the projects with their default model", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const result = yield* threadsHandlers.project_list({}).pipe(Effect.provide(harness.layer));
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
      const all = yield* threadsHandlers.thread_list({}).pipe(Effect.provide(harness.layer));
      assert.deepStrictEqual(
        all.threads.map((thread) => [thread.threadId, thread.state]),
        [
          [WORKER_ID, "needs-you"],
          [RELAY_ID, "finished"],
        ],
      );
      assert.strictEqual(all.total, 2);
      assert.isFalse(all.hasMore);

      const limited = yield* threadsHandlers
        .thread_list({ limit: 1 })
        .pipe(Effect.provide(harness.layer));
      assert.strictEqual(limited.threads.length, 1);
      assert.strictEqual(limited.total, 2);
      assert.isTrue(limited.hasMore);

      const needsYou = yield* threadsHandlers
        .thread_list({ state: ["needs-you"], projectId: PROJECT_ID })
        .pipe(Effect.provide(harness.layer));
      assert.deepStrictEqual(
        needsYou.threads.map((thread) => thread.threadId),
        [WORKER_ID],
      );

      const archived = yield* threadsHandlers
        .thread_list({ state: ["archived"], limit: 1 })
        .pipe(Effect.provide(harness.layer));
      assert.deepStrictEqual(
        archived.threads.map((thread) => [thread.threadId, thread.state]),
        [[ARCHIVED_ID, "archived"]],
      );
      assert.strictEqual(archived.total, 1);
    }),
  );

  it.effect("thread_list drops settled threads before the limit on includeSettled: false", () =>
    Effect.gen(function* () {
      const SETTLED_ID = ThreadId.make("thread-settled");
      const AUTO_SETTLED_ID = ThreadId.make("thread-auto-settled");
      const UNSETTLED_ID = ThreadId.make("thread-unsettled");
      const harness = yield* makeHarness({
        threads: [
          makeThread(WORKER_ID, {
            hasPendingApprovals: true,
            updatedAt: "2026-09-03T14:00:00.000Z",
          }),
          makeThread(SETTLED_ID, {
            hasPendingApprovals: true,
            settledOverride: "settled",
            settledAt: NOW,
            updatedAt: "2026-09-03T13:00:00.000Z",
          }),
          makeThread(AUTO_SETTLED_ID, {
            hasPendingApprovals: true,
            settledAt: NOW,
            updatedAt: "2026-09-03T12:00:00.000Z",
          }),
          makeThread(UNSETTLED_ID, {
            hasPendingApprovals: true,
            settledOverride: "active",
            settledAt: NOW,
            updatedAt: "2026-09-03T11:00:00.000Z",
          }),
        ],
      });

      const all = yield* threadsHandlers
        .thread_list({ state: ["needs-you"] })
        .pipe(Effect.provide(harness.layer));
      assert.deepStrictEqual(
        all.threads.map((thread) => [thread.threadId, thread.settled]),
        [
          [WORKER_ID, false],
          [SETTLED_ID, true],
          [AUTO_SETTLED_ID, true],
          [UNSETTLED_ID, false],
        ],
      );
      assert.strictEqual(all.total, 4);

      const unsettled = yield* threadsHandlers
        .thread_list({ state: ["needs-you"], includeSettled: false })
        .pipe(Effect.provide(harness.layer));
      assert.deepStrictEqual(
        unsettled.threads.map((thread) => thread.threadId),
        [WORKER_ID, UNSETTLED_ID],
      );
      // total/hasMore count only what survived the filter.
      assert.strictEqual(unsettled.total, 2);
      assert.isFalse(unsettled.hasMore);

      // The filter runs before `limit`, so a page is never padded with settled rows.
      const limited = yield* threadsHandlers
        .thread_list({ state: ["needs-you"], includeSettled: false, limit: 1 })
        .pipe(Effect.provide(harness.layer));
      assert.deepStrictEqual(
        limited.threads.map((thread) => thread.threadId),
        [WORKER_ID],
      );
      assert.strictEqual(limited.total, 2);
      assert.isTrue(limited.hasMore);
    }),
  );

  it.effect("thread_list sweeps strictly after updatedAt and latest turn timestamps", () =>
    Effect.gen(function* () {
      const cutoff = "2026-09-03T11:30:00.000Z";
      const before = "2026-09-03T11:20:00.000Z";
      const after = "2026-09-03T11:40:00.000Z";
      const updatedId = ThreadId.make("thread-updated");
      const requestedId = ThreadId.make("thread-requested");
      const completedId = ThreadId.make("thread-completed");
      const equalId = ThreadId.make("thread-equal");
      const harness = yield* makeHarness({
        threads: [
          makeThread(updatedId, {
            updatedAt: after,
            latestTurn: latestTurn({ requestedAt: before, completedAt: before }),
          }),
          makeThread(requestedId, {
            updatedAt: before,
            latestTurn: latestTurn({ requestedAt: after, completedAt: before }),
          }),
          makeThread(completedId, {
            updatedAt: before,
            latestTurn: latestTurn({ requestedAt: before, completedAt: after }),
          }),
          makeThread(equalId, {
            updatedAt: cutoff,
            latestTurn: latestTurn({ requestedAt: cutoff, completedAt: cutoff }),
          }),
        ],
      });
      const result = yield* threadsHandlers
        .thread_list({ updatedAfter: cutoff })
        .pipe(Effect.provide(harness.layer));

      assert.deepStrictEqual(
        result.threads.map((thread) => thread.threadId).toSorted(),
        [completedId, requestedId, updatedId].toSorted(),
      );
      assert.strictEqual(result.total, 3);
      assert.strictEqual(result.updatedAfter, cutoff);
      assert.isString(result.serverTime);
      assert.isFinite(Date.parse(result.serverTime));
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
      const page = yield* threadsHandlers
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

      const older = yield* threadsHandlers
        .thread_transcript({ threadId: WORKER_ID, beforeCursor: "cursor-older" })
        .pipe(Effect.provide(harness.layer));
      assert.deepStrictEqual(
        older.messages.map((entry) => entry.messageId),
        ["m-old"],
      );
      assert.deepStrictEqual(older.page, { beforeCursor: null, hasMore: false });

      const missing = yield* threadsHandlers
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
      const result = singleSummary(
        yield* threadsHandlers
          .thread_summaries({ threadId: WORKER_ID, maxChars: 20 })
          .pipe(Effect.provide(harness.layer)),
      );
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

      const batch = yield* threadsHandlers
        .thread_summaries({ threadIds: [WORKER_ID, RELAY_ID] })
        .pipe(Effect.provide(harness.layer));
      if (!("summaries" in batch)) throw new Error("expected batch summaries");
      assert.deepStrictEqual(
        batch.summaries.map((summary) => summary.threadId),
        [WORKER_ID, RELAY_ID],
      );
      assert.deepStrictEqual(
        batch.summaries.map((summary) => summary.title),
        ["Release watcher", "Threads"],
      );

      const missing = yield* threadsHandlers
        .thread_summaries({ threadIds: [WORKER_ID, ThreadId.make("thread-missing")] })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.strictEqual(missing.tool, "thread_summaries");
      assert.match(missing.detail, /not found or archived/);
    }),
  );
});

describe("Phi workspace state command-center output", () => {
  it.effect("returns only the latest turn's workspace state in status and summaries", () =>
    Effect.gen(function* () {
      const state = {
        id: EventId.make("workspace-state"),
        tone: "info" as const,
        kind: "workspace-state.recorded",
        summary: "Session state",
        payload: {
          endState: "awaiting-human",
          question: "Deploy it?",
          openItems: ["Review CI"],
          feadsEpic: "forca-zaa",
          requestId: "legacy-passive-request",
          recordedAt: "2026-09-03T11:45:00.000Z",
        },
        turnId: TurnId.make("turn-1"),
        createdAt: "2026-09-03T11:45:00.000Z",
        sequence: 2,
      } satisfies OrchestrationThreadActivity;
      const turnOne = {
        id: EventId.make("turn-one"),
        tone: "info" as const,
        kind: "turn.started",
        summary: "Turn started",
        payload: {},
        turnId: TurnId.make("turn-1"),
        createdAt: "2026-09-03T11:40:00.000Z",
        sequence: 1,
      } satisfies OrchestrationThreadActivity;
      const legacyPassiveQuestion = {
        id: EventId.make("legacy-passive-question"),
        tone: "info" as const,
        kind: "user-input.requested",
        summary: "User input requested",
        payload: {
          requestId: "legacy-passive-request",
          questions: [
            {
              id: "value",
              header: "Decision",
              question: "Deploy it?",
              options: [],
              multiSelect: false,
            },
          ],
        },
        turnId: null,
        createdAt: "2026-09-03T11:45:01.000Z",
        sequence: 3,
      } satisfies OrchestrationThreadActivity;
      const harness = yield* makeHarness({
        threads: [makeThread(RELAY_ID), makeThread(WORKER_ID, { hasPendingUserInput: true })],
        activities: { [WORKER_ID]: [state, turnOne, legacyPassiveQuestion] },
      });
      const status = yield* threadsHandlers
        .thread_status({ threadId: WORKER_ID })
        .pipe(Effect.provide(harness.layer));
      const summaries = singleSummary(
        yield* threadsHandlers
          .thread_summaries({ threadId: WORKER_ID })
          .pipe(Effect.provide(harness.layer)),
      );
      const expected = {
        endState: "awaiting-human" as const,
        question: "Deploy it?",
        openItems: ["Review CI"],
        feadsEpic: "forca-zaa",
        recordedAt: "2026-09-03T11:45:00.000Z",
      };
      assert.strictEqual(status.state, "needs-you");
      assert.deepStrictEqual(status.pendingRequests, []);
      assert.deepStrictEqual(status.latestWorkspaceState, expected);
      assert.deepStrictEqual(summaries.latestWorkspaceState, expected);

      const superseded = {
        ...turnOne,
        id: EventId.make("turn-two"),
        turnId: TurnId.make("turn-2"),
        sequence: 3,
      };
      const laterHarness = yield* makeHarness({
        threads: [
          makeThread(RELAY_ID),
          makeThread(WORKER_ID, {
            latestTurn: latestTurn({ turnId: TurnId.make("turn-2") }),
          }),
        ],
        activities: { [WORKER_ID]: [state, turnOne, superseded] },
      });
      const laterStatus = yield* threadsHandlers
        .thread_status({ threadId: WORKER_ID })
        .pipe(Effect.provide(laterHarness.layer));
      const laterSummaries = singleSummary(
        yield* threadsHandlers
          .thread_summaries({ threadId: WORKER_ID })
          .pipe(Effect.provide(laterHarness.layer)),
      );
      assert.strictEqual(laterStatus.latestWorkspaceState, null);
      assert.strictEqual(laterSummaries.latestWorkspaceState, null);
    }),
  );
});

describe("Threads toolkit handlers", () => {
  it.effect("refuses every tool without the command-center capability", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        invocation: scope({ capabilities: new Set(["preview"]) }),
      });
      const error = yield* threadsHandlers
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
      const status = yield* threadsHandlers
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
      const status = yield* threadsHandlers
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
        threadsListenSummary("needs-you", status),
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
      const status = yield* threadsHandlers
        .thread_status({ threadId: WORKER_ID })
        .pipe(Effect.provide(harness.layer));
      // The shell says nothing is pending, so stale activities are not consulted.
      assert.deepStrictEqual(status.pendingRequests, []);
    }),
  );

  it.effect("thread_status fails cleanly for an unknown thread", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const error = yield* threadsHandlers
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
      const result = yield* threadsHandlers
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
      // Forwards join the durable queue so a busy target is not raw-steered.
      assert.strictEqual(command.deliveryMode, "after-turn");
    }),
  );

  it.effect("thread_forward refuses to talk to itself", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const error = yield* threadsHandlers
        .thread_forward({ threadId: RELAY_ID, text: "hello" })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.include(error.detail, "itself");
      assert.deepStrictEqual(yield* recorded(harness.commands), []);
    }),
  );

  it.effect("thread_create creates the thread, then starts its first turn", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const result = yield* threadsHandlers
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
      const result = yield* threadsHandlers
        .thread_create({ text: "do the thing", title: "Thing" })
        .pipe(Effect.provide(harness.layer));
      assert.strictEqual(result.title, "Thing");

      const error = yield* threadsHandlers
        .thread_create({ text: "do the thing", projectId: ProjectId.make("project-missing") })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.include(error.detail, "project-missing");
    }),
  );

  it.effect("an environment session creates threads without an origin or a work log", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ invocation: environmentSessionScope() });
      // No calling thread to borrow a project from.
      const missing = yield* threadsHandlers
        .thread_create({ text: "do the thing" })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.include(missing.detail, "projectId is required");
      assert.deepStrictEqual(yield* recorded(harness.commands), []);

      const result = yield* threadsHandlers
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
      yield* threadsHandlers
        .thread_forward({ threadId: WORKER_ID, text: "ship it" })
        .pipe(Effect.provide(harness.layer));
      yield* threadsHandlers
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
      const nothing = yield* threadsHandlers
        .thread_update({ threadId: WORKER_ID })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.include(nothing.detail, "at least one");

      const result = yield* threadsHandlers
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

      yield* threadsHandlers
        .thread_update({ threadId: WORKER_ID, settled: false, archived: false })
        .pipe(Effect.provide(harness.layer));
      const [unsettle, unarchive] = (yield* recorded(harness.commands)).slice(4);
      assert.strictEqual(unsettle?.type, "thread.unsettle");
      assert.strictEqual(unarchive?.type, "thread.unarchive");
    }),
  );

  it.effect("thread_update carries the shell fields the thread header owns", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* threadsHandlers
        .thread_update({
          threadId: WORKER_ID,
          regenerateTitle: true,
          icon: "git-branch",
          branch: "feature/retry",
          worktreePath: null,
          interactionMode: "plan",
          pinned: true,
          snoozedUntil: "2026-09-10T09:00:00.000Z",
        })
        .pipe(Effect.provide(harness.layer));
      const commands = yield* recorded(harness.commands);
      assert.deepStrictEqual(
        commands.map((command) => command.type),
        ["thread.meta.update", "thread.interaction-mode.set", "thread.pin", "thread.snooze"],
      );
      const [meta, interaction, , snooze] = commands;
      if (
        meta?.type !== "thread.meta.update" ||
        interaction?.type !== "thread.interaction-mode.set" ||
        snooze?.type !== "thread.snooze"
      ) {
        assert.fail("expected meta.update, interaction-mode.set and snooze");
      }
      assert.strictEqual(meta.regenerateTitle, true);
      assert.isUndefined(meta.title);
      assert.strictEqual(meta.icon, "git-branch");
      assert.strictEqual(meta.branch, "feature/retry");
      // null is a real value here: it clears the worktree back to the project root.
      assert.isNull(meta.worktreePath);
      assert.strictEqual(interaction.interactionMode, "plan");
      assert.strictEqual(snooze.snoozedUntil, "2026-09-10T09:00:00.000Z");
    }),
  );

  it.effect("thread_update reverses pin and snooze, and refuses title with regenerateTitle", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* threadsHandlers
        .thread_update({ threadId: WORKER_ID, pinned: false, snoozedUntil: null })
        .pipe(Effect.provide(harness.layer));
      const commands = yield* recorded(harness.commands);
      assert.deepStrictEqual(
        commands.map((command) => command.type),
        ["thread.unpin", "thread.unsnooze"],
      );
      const unsnooze = commands[1];
      if (unsnooze?.type !== "thread.unsnooze") assert.fail("expected thread.unsnooze");
      assert.strictEqual(unsnooze.reason, "user");

      // The command schema forbids the pair and a direct engine dispatch skips
      // that decode, so the handler has to refuse it.
      const conflict = yield* threadsHandlers
        .thread_update({ threadId: WORKER_ID, title: "Renamed", regenerateTitle: true })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.include(conflict.detail, "not both");
      assert.strictEqual((yield* recorded(harness.commands)).length, 2);
    }),
  );

  it.effect("thread_create honours an explicit modelSelection over the project default", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const explicit = { instanceId: ProviderInstanceId.make("phi"), model: "fable" };
      yield* threadsHandlers
        .thread_create({
          text: "ship the thing",
          modelSelection: explicit,
          interactionMode: "plan",
          branch: "feature/ship",
          worktreePath: "/workspace/exowatt-ship",
        })
        .pipe(Effect.provide(harness.layer));
      const [create, turn] = yield* recorded(harness.commands);
      if (create?.type !== "thread.create" || turn?.type !== "thread.turn.start") {
        assert.fail("expected thread.create then thread.turn.start");
      }
      assert.deepStrictEqual(create.modelSelection, explicit);
      assert.notDeepEqual(create.modelSelection, PROJECT_MODEL);
      assert.strictEqual(create.interactionMode, "plan");
      assert.strictEqual(create.branch, "feature/ship");
      assert.strictEqual(create.worktreePath, "/workspace/exowatt-ship");
      assert.deepStrictEqual(turn.modelSelection, explicit);
      assert.strictEqual(turn.interactionMode, "plan");
    }),
  );

  it.effect("thread_interrupt and thread_stop are the two ways to stop work", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* threadsHandlers
        .thread_interrupt({ threadId: WORKER_ID, turnId: TurnId.make("turn-1") })
        .pipe(Effect.provide(harness.layer));
      yield* threadsHandlers
        .thread_interrupt({ threadId: WORKER_ID })
        .pipe(Effect.provide(harness.layer));
      yield* threadsHandlers
        .thread_stop({ threadId: WORKER_ID })
        .pipe(Effect.provide(harness.layer));
      const commands = yield* recorded(harness.commands);
      assert.deepStrictEqual(
        commands.map((command) => command.type),
        ["thread.turn.interrupt", "thread.turn.interrupt", "thread.session.stop"],
      );
      const [targeted, untargeted, stop] = commands;
      if (
        targeted?.type !== "thread.turn.interrupt" ||
        untargeted?.type !== "thread.turn.interrupt" ||
        stop?.type !== "thread.session.stop"
      ) {
        assert.fail("expected two interrupts then a session stop");
      }
      assert.strictEqual(targeted.turnId, "turn-1");
      // Absent, not null: the decider reads "whatever is running".
      assert.isUndefined(untargeted.turnId);
      assert.strictEqual(stop.threadId, WORKER_ID);
      assert.isUndefined(stop.onlyIfSettled);
    }),
  );

  it.effect("the pin and snooze tools map onto their own commands", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* threadsHandlers
        .thread_pin({ threadId: WORKER_ID, orderKey: "a0" })
        .pipe(Effect.provide(harness.layer));
      yield* threadsHandlers
        .thread_pin({ threadId: WORKER_ID })
        .pipe(Effect.provide(harness.layer));
      yield* threadsHandlers
        .thread_pin_reorder({ threadId: WORKER_ID, orderKey: "a5" })
        .pipe(Effect.provide(harness.layer));
      yield* threadsHandlers
        .thread_unpin({ threadId: WORKER_ID })
        .pipe(Effect.provide(harness.layer));
      yield* threadsHandlers
        .thread_snooze({ threadId: WORKER_ID, snoozedUntil: "2026-09-11T08:00:00.000Z" })
        .pipe(Effect.provide(harness.layer));
      yield* threadsHandlers
        .thread_unsnooze({ threadId: WORKER_ID })
        .pipe(Effect.provide(harness.layer));
      const commands = yield* recorded(harness.commands);
      assert.deepStrictEqual(
        commands.map((command) => command.type),
        [
          "thread.pin",
          "thread.pin",
          "thread.pin.reorder",
          "thread.unpin",
          "thread.snooze",
          "thread.unsnooze",
        ],
      );
      const [keyed, keyless, reorder, , snooze, unsnooze] = commands;
      if (
        keyed?.type !== "thread.pin" ||
        keyless?.type !== "thread.pin" ||
        reorder?.type !== "thread.pin.reorder" ||
        snooze?.type !== "thread.snooze" ||
        unsnooze?.type !== "thread.unsnooze"
      ) {
        assert.fail("expected the pin and snooze command shapes");
      }
      assert.strictEqual(keyed.orderKey, "a0");
      assert.isUndefined(keyless.orderKey);
      assert.strictEqual(reorder.orderKey, "a5");
      assert.strictEqual(snooze.snoozedUntil, "2026-09-11T08:00:00.000Z");
      assert.strictEqual(unsnooze.reason, "user");
    }),
  );

  it.effect("thread_respond relays an approval decision or user-input answers", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const requestId = ApprovalRequestId.make("request-1");
      yield* threadsHandlers
        .thread_respond({ threadId: WORKER_ID, requestId, decision: "accept" })
        .pipe(Effect.provide(harness.layer));
      yield* threadsHandlers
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
      const neither = yield* threadsHandlers
        .thread_respond({ threadId: WORKER_ID, requestId })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      const both = yield* threadsHandlers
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
      yield* threadsHandlers
        .thread_respond({ threadId: WORKER_ID, answers: { paint: "Green" } })
        .pipe(Effect.provide(harness.layer));
      const [command] = yield* recorded(harness.commands);
      if (command?.type !== "thread.user-input.respond") {
        assert.fail("expected a thread.user-input.respond command");
      }
      assert.strictEqual(command.requestId, ApprovalRequestId.make("question-1"));
      assert.deepStrictEqual(command.answers, { colour: "Green" });

      // No pending approval: an approval decision has nothing to land on.
      const none = yield* threadsHandlers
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
      const error = yield* threadsHandlers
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
      yield* threadsHandlers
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

      const self = yield* threadsHandlers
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
      yield* threadsHandlers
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
      const error = yield* threadsHandlers
        .thread_release({ threadId: WORKER_ID })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.include(error.detail, "not supervised");

      yield* threadsHandlers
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
      const result = yield* threadsHandlers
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

      const fiber = yield* threadsHandlers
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

      const fiber = yield* threadsHandlers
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
      const fiber = yield* threadsHandlers
        .thread_listen({ threadId: WORKER_ID, timeoutMs: THREADS_LISTEN_MAX_MS * 10 })
        .pipe(Effect.provide(harness.layer), Effect.forkChild);
      yield* TestClock.adjust(THREADS_LISTEN_MAX_MS);
      const result = yield* Fiber.join(fiber);
      assert.strictEqual(result.milestone, "timeout");
      assert.strictEqual(result.waitedMs, THREADS_LISTEN_MAX_MS);
    }),
  );

  it.effect("thread_listen surfaces a thread that disappears as a tool error", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ threads: [makeThread(RELAY_ID)] });
      const error: ThreadsToolError = yield* threadsHandlers
        .thread_listen({ threadId: WORKER_ID })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.strictEqual(error.tool, "thread_listen");
    }),
  );
});

describe("Threads work log", () => {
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
      const created = yield* threadsHandlers
        .thread_create({ text: "Update the README" })
        .pipe(Effect.provide(harness.layer));
      yield* threadsHandlers
        .thread_forward({ threadId: WORKER_ID, text: "ship it" })
        .pipe(Effect.provide(harness.layer));
      yield* threadsHandlers
        .thread_respond({ threadId: WORKER_ID, requestId, decision: "accept" })
        .pipe(Effect.provide(harness.layer));
      yield* threadsHandlers
        .thread_supervise({ threadId: WORKER_ID })
        .pipe(Effect.provide(harness.layer));
      yield* threadsHandlers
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

      const fiber = yield* threadsHandlers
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
      const fiber = yield* threadsHandlers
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
      const result = yield* threadsHandlers
        .thread_forward({ threadId: WORKER_ID, text: "ship it" })
        .pipe(Effect.provide(harness.layer));
      assert.strictEqual(result.threadId, WORKER_ID);
    }),
  );
});

describe("Threads thread reads", () => {
  it.effect("thread_detail reports every field the thread header renders", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        threads: [
          makeThread(RELAY_ID),
          makeThread(WORKER_ID, {
            interactionMode: "plan",
            branch: "feature/retry",
            worktreePath: "/workspace/exowatt-retry",
            linkedPullRequest: {
              projectId: PROJECT_ID,
              repository: "exowatt/p3code",
              number: 118,
              url: "https://github.com/exowatt/p3code/pull/118",
            },
            pinnedAt: NOW,
            pinOrderKey: "a0",
            snoozedUntil: "2026-09-11T08:00:00.000Z",
            settledOverride: "settled",
            icon: "git-branch",
            origin: { threadId: RELAY_ID },
            hasPendingApprovals: true,
          }),
        ],
        activities: {
          [WORKER_ID]: [
            requestActivity("approval.requested", "req-1", {
              detail: "Run `pnpm test`?",
              options: [{ id: "allow", label: "Allow" }],
            }),
          ],
        },
      });
      const detail = yield* threadsHandlers
        .thread_detail({ threadId: WORKER_ID })
        .pipe(Effect.provide(harness.layer));
      assert.strictEqual(detail.state, "needs-you");
      assert.strictEqual(detail.interactionMode, "plan");
      assert.strictEqual(detail.runtimeMode, "full-access");
      assert.strictEqual(detail.branch, "feature/retry");
      assert.strictEqual(detail.worktreePath, "/workspace/exowatt-retry");
      assert.strictEqual(detail.linkedPullRequest?.number, 118);
      assert.isTrue(detail.pinned);
      assert.strictEqual(detail.pinOrderKey, "a0");
      assert.strictEqual(detail.snoozedUntil, "2026-09-11T08:00:00.000Z");
      assert.isTrue(detail.settled);
      assert.isFalse(detail.archived);
      assert.strictEqual(detail.icon, "git-branch");
      assert.deepStrictEqual(detail.origin, { threadId: RELAY_ID });
      assert.strictEqual(detail.createdAt, "2026-09-03T11:00:00.000Z");
      // The fields thread_status already had come along, requests included.
      assert.deepStrictEqual(
        detail.pendingRequests.map((request) => request.prompt),
        ["Run `pnpm test`?"],
      );
    }),
  );

  it("threadsThreadDetail leaves the optional shell fields as nulls", () => {
    // A shell from a pre-pin, pre-snooze server omits those keys entirely.
    const detail = threadsThreadDetail(makeThread(WORKER_ID));
    assert.isFalse(detail.pinned);
    assert.isNull(detail.pinOrderKey);
    assert.isNull(detail.snoozedUntil);
    assert.isNull(detail.linkedPullRequest);
    assert.isNull(detail.icon);
    assert.isNull(detail.origin);
    assert.isFalse(detail.settled);
  });

  it.effect("thread_search passes the query and limit to the projection", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const found = yield* threadsHandlers
        .thread_search({ query: "retry", limit: 5 })
        .pipe(Effect.provide(harness.layer));
      assert.deepStrictEqual(
        found.matches.map((match) => [match.threadId, match.snippet]),
        [[WORKER_ID, "…add a retry to the uploader…"]],
      );
      assert.deepStrictEqual(yield* Ref.get(harness.searchCalls), [{ query: "retry", limit: 5 }]);

      // Omitted limit stays omitted, so the projection applies its own default.
      yield* threadsHandlers.thread_search({ query: "retry" }).pipe(Effect.provide(harness.layer));
      assert.deepStrictEqual((yield* Ref.get(harness.searchCalls))[1], {
        query: "retry",
        limit: undefined,
      });
    }),
  );
});

describe("threadsDiffRange", () => {
  it("resolves the three input forms and names an ambiguous one", () => {
    assert.deepStrictEqual(threadsDiffRange({ threadId: WORKER_ID, turnCount: 3 }), {
      fromTurnCount: 2,
      toTurnCount: 3,
      full: false,
    });
    assert.deepStrictEqual(
      threadsDiffRange({ threadId: WORKER_ID, fromTurnCount: 1, toTurnCount: 4 }),
      { fromTurnCount: 1, toTurnCount: 4, full: false },
    );
    assert.deepStrictEqual(threadsDiffRange({ threadId: WORKER_ID, full: true, toTurnCount: 4 }), {
      fromTurnCount: 0,
      toTurnCount: 4,
      full: true,
    });
    // `full` with turnCount reads it as the endpoint rather than one turn.
    assert.deepStrictEqual(threadsDiffRange({ threadId: WORKER_ID, full: true, turnCount: 4 }), {
      fromTurnCount: 0,
      toTurnCount: 4,
      full: true,
    });

    const both = threadsDiffRange({ threadId: WORKER_ID, turnCount: 3, toTurnCount: 4 });
    assert.include("error" in both ? both.error : "", "not both");
    const fullWithFrom = threadsDiffRange({
      threadId: WORKER_ID,
      full: true,
      fromTurnCount: 1,
      toTurnCount: 4,
    });
    assert.include("error" in fullWithFrom ? fullWithFrom.error : "", "drop fromTurnCount");
    const fullWithoutEnd = threadsDiffRange({ threadId: WORKER_ID, full: true });
    assert.include("error" in fullWithoutEnd ? fullWithoutEnd.error : "", "toTurnCount");
    const nothing = threadsDiffRange({ threadId: WORKER_ID });
    assert.include("error" in nothing ? nothing.error : "", "pass turnCount");
    const backwards = threadsDiffRange({
      threadId: WORKER_ID,
      fromTurnCount: 4,
      toTurnCount: 1,
    });
    assert.include("error" in backwards ? backwards.error : "", "less than or equal");
  });
});

describe("thread_diff", () => {
  it.effect("reads one turn, a range, or the whole thread", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ diff: "diff --git a/x b/x\n+one\n" });
      const turn = yield* threadsHandlers
        .thread_diff({ threadId: WORKER_ID, turnCount: 3, ignoreWhitespace: false })
        .pipe(Effect.provide(harness.layer));
      assert.deepStrictEqual(
        [turn.fromTurnCount, turn.toTurnCount, turn.full, turn.truncated],
        [2, 3, false, false],
      );
      assert.strictEqual(turn.diff, "diff --git a/x b/x\n+one\n");

      const whole = yield* threadsHandlers
        .thread_diff({ threadId: WORKER_ID, full: true, toTurnCount: 3 })
        .pipe(Effect.provide(harness.layer));
      assert.deepStrictEqual([whole.fromTurnCount, whole.toTurnCount, whole.full], [0, 3, true]);

      assert.deepStrictEqual(yield* Ref.get(harness.diffCalls), [
        {
          kind: "turn",
          threadId: WORKER_ID,
          fromTurnCount: 2,
          toTurnCount: 3,
          ignoreWhitespace: false,
        },
        {
          kind: "full-thread",
          threadId: WORKER_ID,
          fromTurnCount: null,
          toTurnCount: 3,
          ignoreWhitespace: undefined,
        },
      ]);
    }),
  );

  it.effect("bounds the patch at maxChars and says it did", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ diff: "+".repeat(5_000) });
      const bounded = yield* threadsHandlers
        .thread_diff({ threadId: WORKER_ID, turnCount: 1, maxChars: 100 })
        .pipe(Effect.provide(harness.layer));
      assert.isTrue(bounded.truncated);
      assert.strictEqual(bounded.diff.length, 101);
      assert.isTrue(bounded.diff.endsWith("…"));

      // The default budget is generous enough that the same patch fits.
      const whole = yield* threadsHandlers
        .thread_diff({ threadId: WORKER_ID, turnCount: 1 })
        .pipe(Effect.provide(harness.layer));
      assert.isFalse(whole.truncated);
      assert.strictEqual(whole.diff.length, 5_000);
    }),
  );

  it.effect("refuses an ambiguous range without touching the checkpoint store", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const error = yield* threadsHandlers
        .thread_diff({ threadId: WORKER_ID })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.strictEqual(error.tool, "thread_diff");
      assert.include(error.detail, "pass turnCount");
      assert.deepStrictEqual(yield* Ref.get(harness.diffCalls), []);
    }),
  );
});

describe("Threads destructive tools", () => {
  // A relay session holds the command-center capability, so only the principal
  // check stands between a prompt-injected in-app agent and the user's work.
  it.effect("thread_delete works for a thread's own agent and refuses an unconfirmed caller", () =>
    Effect.gen(function* () {
      // Exowatt: an in-app agent may act on its environment; confirm is the guard.
      const relay = yield* makeHarness();
      yield* threadsHandlers
        .thread_delete({ threadId: WORKER_ID, confirm: true })
        .pipe(Effect.provide(relay.layer));
      assert.strictEqual((yield* recorded(relay.commands)).length, 1);

      const outside = yield* makeHarness({ invocation: environmentSessionScope() });
      const unconfirmed = yield* threadsHandlers
        .thread_delete({ threadId: WORKER_ID, confirm: false as unknown as true })
        .pipe(Effect.flip, Effect.provide(outside.layer));
      assert.include(unconfirmed.detail, "confirm: true");
      assert.deepStrictEqual(yield* recorded(outside.commands), []);
    }),
  );

  it.effect("thread_delete dispatches thread.delete for a confirmed outside agent", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ invocation: environmentSessionScope() });
      const result = yield* threadsHandlers
        .thread_delete({ threadId: WORKER_ID, confirm: true })
        .pipe(Effect.provide(harness.layer));
      assert.strictEqual(result.threadId, WORKER_ID);
      const commands = yield* recorded(harness.commands);
      assert.deepStrictEqual(
        commands.map((command) => command.type),
        ["thread.delete"],
      );
    }),
  );

  it.effect("thread_revert works for a thread's own agent and refuses an unconfirmed caller", () =>
    Effect.gen(function* () {
      // Exowatt: an in-app agent may act on its environment; confirm is the guard.
      const relay = yield* makeHarness();
      yield* threadsHandlers
        .thread_revert({ threadId: WORKER_ID, turnCount: 2, confirm: true })
        .pipe(Effect.provide(relay.layer));
      assert.strictEqual((yield* recorded(relay.commands)).length, 1);

      const outside = yield* makeHarness({ invocation: environmentSessionScope() });
      const unconfirmed = yield* threadsHandlers
        .thread_revert({ threadId: WORKER_ID, turnCount: 2, confirm: false as unknown as true })
        .pipe(Effect.flip, Effect.provide(outside.layer));
      assert.include(unconfirmed.detail, "confirm: true");
      assert.deepStrictEqual(yield* recorded(outside.commands), []);
    }),
  );

  it.effect("thread_revert names the checkpoint to restore", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ invocation: environmentSessionScope() });
      yield* threadsHandlers
        .thread_revert({ threadId: WORKER_ID, turnCount: 2, confirm: true })
        .pipe(Effect.provide(harness.layer));
      const [revert] = yield* recorded(harness.commands);
      if (revert?.type !== "thread.checkpoint.revert") {
        assert.fail("expected thread.checkpoint.revert");
      }
      assert.strictEqual(revert.turnCount, 2);
      assert.strictEqual(revert.threadId, WORKER_ID);
    }),
  );

  it.effect("project_delete works for a thread's own agent and refuses an unconfirmed caller", () =>
    Effect.gen(function* () {
      // Exowatt: an in-app agent may act on its environment; confirm is the guard.
      const relay = yield* makeHarness();
      yield* threadsHandlers
        .project_delete({ projectId: PROJECT_ID, confirm: true })
        .pipe(Effect.provide(relay.layer));
      assert.strictEqual((yield* recorded(relay.commands)).length, 1);

      const outside = yield* makeHarness({ invocation: environmentSessionScope() });
      const unconfirmed = yield* threadsHandlers
        .project_delete({ projectId: PROJECT_ID, confirm: false as unknown as true })
        .pipe(Effect.flip, Effect.provide(outside.layer));
      assert.include(unconfirmed.detail, "confirm: true");
      assert.deepStrictEqual(yield* recorded(outside.commands), []);
    }),
  );

  it.effect("project_delete passes force through and refuses an unknown project", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ invocation: environmentSessionScope() });
      yield* threadsHandlers
        .project_delete({ projectId: PROJECT_ID, force: true, confirm: true })
        .pipe(Effect.provide(harness.layer));
      const [remove] = yield* recorded(harness.commands);
      if (remove?.type !== "project.delete") assert.fail("expected project.delete");
      assert.strictEqual(remove.force, true);

      const missing = yield* threadsHandlers
        .project_delete({ projectId: ProjectId.make("project-missing"), confirm: true })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.include(missing.detail, "project-missing");
      assert.strictEqual((yield* recorded(harness.commands)).length, 1);
    }),
  );
});

describe("Threads project tools", () => {
  it.effect("project_create and project_update refuse a credential without the capability", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        invocation: scope({ capabilities: new Set(["preview"]) }),
      });
      const created = yield* threadsHandlers
        .project_create({ title: "New", workspaceRoot: "/workspace/new" })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.strictEqual(created.tool, "project_create");
      assert.include(created.detail, "command-center");

      const updated = yield* threadsHandlers
        .project_update({ projectId: PROJECT_ID, title: "Renamed" })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.strictEqual(updated.tool, "project_update");
      assert.include(updated.detail, "command-center");

      assert.deepStrictEqual(yield* recorded(harness.commands), []);
      // Refused before the workspace root was even normalized.
      assert.deepStrictEqual(yield* Ref.get(harness.workspaceRootCalls), []);
    }),
  );

  it.effect("project_create normalizes the root and mints a fresh project id", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ invocation: environmentSessionScope() });
      const model = { instanceId: ProviderInstanceId.make("phi"), model: "opus" };
      const result = yield* threadsHandlers
        .project_create({
          title: "Lightspeed",
          workspaceRoot: "/workspace/lightspeed/",
          createWorkspaceRootIfMissing: true,
          defaultModelSelection: model,
        })
        .pipe(Effect.provide(harness.layer));
      assert.strictEqual(result.workspaceRoot, "/workspace/lightspeed");
      assert.notStrictEqual(result.projectId, PROJECT_ID);
      assert.deepStrictEqual(yield* Ref.get(harness.workspaceRootCalls), [
        { workspaceRoot: "/workspace/lightspeed/", createIfMissing: true },
      ]);
      const [create] = yield* recorded(harness.commands);
      if (create?.type !== "project.create") assert.fail("expected project.create");
      assert.strictEqual(create.projectId, result.projectId);
      assert.strictEqual(create.title, "Lightspeed");
      // The normalized root is what is persisted, not what the caller typed.
      assert.strictEqual(create.workspaceRoot, "/workspace/lightspeed");
      assert.strictEqual(create.createWorkspaceRootIfMissing, true);
      assert.deepStrictEqual(create.defaultModelSelection, model);
    }),
  );

  it.effect("project_create surfaces a workspace root that does not exist", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        invocation: environmentSessionScope(),
        missingWorkspaceRoots: ["/workspace/nope"],
      });
      const error = yield* threadsHandlers
        .project_create({ title: "Nope", workspaceRoot: "/workspace/nope" })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.strictEqual(error.tool, "project_create");
      assert.include(error.detail, "/workspace/nope");
      assert.deepStrictEqual(yield* recorded(harness.commands), []);
    }),
  );

  it.effect("project_update carries the whole settings dialog, nulls included", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ invocation: environmentSessionScope() });
      const nothing = yield* threadsHandlers
        .project_update({ projectId: PROJECT_ID })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.include(nothing.detail, "at least one");

      const result = yield* threadsHandlers
        .project_update({
          projectId: PROJECT_ID,
          title: "Exowatt Core",
          workspaceRoot: "/workspace/exowatt/",
          defaultModelSelection: null,
          defaultThreadEnvMode: null,
          faviconPath: "assets/favicon.png",
          scripts: [
            {
              id: "dev",
              name: "Dev",
              command: "pnpm dev",
              icon: "play",
              runOnWorktreeCreate: false,
            },
          ],
        })
        .pipe(Effect.provide(harness.layer));
      assert.strictEqual(result.projectId, PROJECT_ID);
      assert.strictEqual(result.sequence, 42);
      const [update] = yield* recorded(harness.commands);
      if (update?.type !== "project.meta.update") assert.fail("expected project.meta.update");
      assert.strictEqual(update.title, "Exowatt Core");
      assert.strictEqual(update.workspaceRoot, "/workspace/exowatt");
      // null is a real value on both: it clears the override.
      assert.isNull(update.defaultModelSelection);
      assert.isNull(update.defaultThreadEnvMode);
      assert.strictEqual(update.faviconPath, "assets/favicon.png");
      assert.deepStrictEqual(
        update.scripts?.map((script) => script.command),
        ["pnpm dev"],
      );
    }),
  );

  it.effect("project_update refuses an unknown project before dispatching", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ invocation: environmentSessionScope() });
      const error = yield* threadsHandlers
        .project_update({ projectId: ProjectId.make("project-missing"), title: "Nope" })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.include(error.detail, "project-missing");
      assert.deepStrictEqual(yield* recorded(harness.commands), []);
    }),
  );
});
