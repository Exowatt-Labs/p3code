import {
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadShell,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { McpInvocationContext, type McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { makeEnvironmentSessionScope } from "../mcp/McpToolVisibility.ts";
import { threadsHandlers } from "../mcp/toolkits/threads/handlers.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as ExowattThreadWatch from "./ExowattThreadWatch.ts";
import * as ExowattThreadWatchStore from "./ExowattThreadWatchStore.ts";

const NOW = DateTime.makeUnsafe("2026-11-14T12:00:00.000Z");
const PROJECT = ProjectId.make("project-watch");
const CODEX = ProviderInstanceId.make("codex");
const STEWARD = ThreadId.make("thread-steward");
const ALPHA = ThreadId.make("thread-alpha");
const BETA = ThreadId.make("thread-beta");

const shell = (
  id: ThreadId,
  patch: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell =>
  ({
    id,
    projectId: PROJECT,
    title: `Worker ${id}`,
    providerInstanceId: CODEX,
    modelSelection: { instanceId: CODEX, model: "gpt-5.4" },
    createdBy: "user",
    creationSource: "web",
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    latestRunId: RunId.make(`run-${id}`),
    latestRunRequestedAt: NOW,
    latestRunCompletedAt: null,
    status: "running",
    activityRunStatus: "running",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    hasActionableProposedPlan: false,
    updatedAt: NOW,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    ...patch,
  }) as unknown as OrchestrationV2ThreadShell;

const finished = (id: ThreadId, said: string, run = `run-${id}`) =>
  shell(id, {
    status: "completed",
    activityRunStatus: null,
    latestRunId: RunId.make(run),
    latestVisibleMessage: {
      id: MessageId.make(`message-${run}`),
      role: "assistant",
      text: said,
      updatedAt: NOW,
    },
  } as Partial<OrchestrationV2ThreadShell>);

const event = (threadId: ThreadId, type = "run.updated") => ({ type, threadId });

/** One sqlite database per test, shared by every reactor the test builds (a "restart"). */
const makeHarness = Effect.fn("makeThreadWatchHarness")(function* () {
  const shells = yield* Ref.make(
    new Map([STEWARD, ALPHA, BETA].map((id) => [id, shell(id)] as const)),
  );
  const wakes = yield* Queue.unbounded<OrchestrationV2ServerCommand>();
  const threads = Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadShell: (threadId) =>
      Ref.get(shells).pipe(Effect.map((map) => map.get(threadId) ?? null)),
    getProjectThreadRecords: (() =>
      Effect.succeed({ runtimeRequests: [], turnItems: [] } as never)) as never,
    dispatch: (command) =>
      Queue.offer(wakes, command).pipe(Effect.as({ sequence: 1, storedEvents: [] } as never)),
    streamDomainEvents: Stream.never,
  });
  const store = yield* Layer.build(
    ExowattThreadWatchStore.layer.pipe(
      Layer.provideMerge(Layer.effectDiscard(runMigrations())),
      Layer.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
      Layer.provide(NodeCrypto.layer),
    ),
  );
  const context = Layer.merge(threads, Layer.succeedContext(store));
  /** A reactor as the server builds one; closing `scope` is a server shutdown. */
  const boot = Effect.fn("bootThreadWatch")(function* () {
    const service = yield* ExowattThreadWatch.make;
    yield* service.start();
    return service;
  }, Effect.provide(context));
  const setShell = (next: OrchestrationV2ThreadShell) =>
    Ref.update(shells, (map) => new Map(map).set(next.id, next));
  const wakeTexts = Effect.gen(function* () {
    const taken = yield* Queue.clear(wakes);
    return [...taken].map((command) => (command as { text: string }).text);
  });
  return { boot, setShell, wakes, wakeTexts, context };
});

const transition = (
  service: ExowattThreadWatch.ExowattThreadWatch["Service"],
  setShell: (next: OrchestrationV2ThreadShell) => Effect.Effect<void>,
  next: OrchestrationV2ThreadShell,
) =>
  setShell(next).pipe(
    Effect.andThen(service.handle(event(next.id))),
    Effect.andThen(service.drain),
  );

describe("ExowattThreadWatch", () => {
  it.effect("coalesces milestones from several threads into one wake once quiet", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const service = yield* h.boot();
      yield* service.watch({ watcherThreadId: STEWARD, threadIds: [ALPHA, BETA], stallMinutes: 0 });

      yield* transition(service, h.setShell, finished(ALPHA, "Opened the PR."));
      yield* TestClock.adjust("4 seconds");
      yield* transition(
        service,
        h.setShell,
        shell(BETA, { status: "failed", activityRunStatus: null, lastError: "tests failed" }),
      );
      // A second report restarts the quiet window.
      yield* TestClock.adjust("4 seconds");
      assert.strictEqual(yield* Queue.size(h.wakes), 0);
      yield* TestClock.adjust("1 second");

      const wake = yield* Queue.take(h.wakes);
      assert.strictEqual(wake.type, "message.dispatch");
      const message = wake as Extract<OrchestrationV2ServerCommand, { type: "message.dispatch" }>;
      assert.strictEqual(message.threadId, STEWARD);
      assert.deepStrictEqual(message.dispatchMode, { type: "queue_after_active" });
      assert.strictEqual(message.notification?.outcome, "failed");
      const lines = message.text.split("\n");
      assert.strictEqual(lines[0], "[thread watch] 2 thread updates");
      assert.strictEqual(
        lines[1],
        `- finished: "Worker ${ALPHA}": Opened the PR. (thread ${ALPHA})`,
      );
      assert.strictEqual(lines[2], `- failed: "Worker ${BETA}": tests failed (thread ${BETA})`);

      // Events that change no milestone wake nobody.
      yield* service.handle(event(ALPHA));
      yield* service.drain;
      yield* TestClock.adjust("1 minute");
      assert.deepStrictEqual(yield* h.wakeTexts, []);
    }).pipe(Effect.scoped),
  );

  it.effect("a busy batch flushes at its age cap; a new run's finish is new news", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const service = yield* h.boot();
      yield* service.watch({ watcherThreadId: STEWARD, threadIds: [ALPHA], stallMinutes: 0 });
      for (let run = 0; run < 8; run += 1) {
        yield* transition(service, h.setShell, finished(ALPHA, `Pass ${run}.`, `run-${run}`));
        yield* TestClock.adjust("4 seconds");
      }
      const texts = yield* h.wakeTexts;
      assert.strictEqual(texts.length, 1);
      // The latest report per thread and kind wins.
      assert.include(texts[0], "Pass 7.");
      assert.notInclude(texts[0], "Pass 6.");
    }).pipe(Effect.scoped),
  );

  it.effect("reports a stall once per stall, and again after activity stalls anew", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const service = yield* h.boot();
      yield* service.watch({ watcherThreadId: STEWARD, threadIds: [ALPHA], stallMinutes: 15 });

      yield* TestClock.adjust("15 minutes");
      yield* TestClock.adjust("5 seconds");
      const [first] = yield* h.wakeTexts;
      assert.include(
        first,
        `- stalled: "Worker ${ALPHA}": still running, no activity for 15 minutes`,
      );

      yield* TestClock.adjust("30 minutes");
      assert.deepStrictEqual(yield* h.wakeTexts, []);

      yield* service.handle(event(ALPHA));
      yield* service.drain;
      // The stall check runs every 30 seconds, so the report lands within 30s + the quiet window.
      yield* TestClock.adjust("15 minutes");
      yield* TestClock.adjust("35 seconds");
      assert.strictEqual((yield* h.wakeTexts).length, 1);
    }).pipe(Effect.scoped),
  );

  it.effect("watches survive a restart and leave with an archived or deleted thread", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      yield* Effect.scoped(
        h.boot().pipe(
          Effect.flatMap((service) =>
            service.watch({
              watcherThreadId: STEWARD,
              threadIds: [ALPHA, BETA],
              stallMinutes: undefined,
            }),
          ),
        ),
      );

      const restarted = yield* h.boot();
      assert.deepStrictEqual(
        (yield* restarted.list(STEWARD)).map((row) => [row.watchedThreadId, row.stallMinutes]),
        [
          [ALPHA, 15],
          [BETA, 15],
        ],
      );
      yield* transition(restarted, h.setShell, finished(BETA, "Done."));
      yield* TestClock.adjust("5 seconds");
      assert.strictEqual((yield* h.wakeTexts).length, 1);

      yield* restarted.handle(event(ALPHA, "thread.archived"));
      assert.deepStrictEqual(
        (yield* restarted.list(STEWARD)).map((row) => row.watchedThreadId),
        [BETA],
      );
      // Deleting the watcher drops every watch it held, durably.
      yield* restarted.handle(event(STEWARD, "thread.deleted"));
      assert.deepStrictEqual(yield* restarted.list(STEWARD), []);
      const store = yield* ExowattThreadWatchStore.ExowattThreadWatchStore.pipe(
        Effect.provide(h.context),
      );
      assert.deepStrictEqual(yield* store.list(), []);
    }).pipe(Effect.scoped),
  );

  it.effect("thread_watch watches from a thread, lists, and thread_unwatch reverses it", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const service = yield* h.boot();
      const asThread = {
        environmentId: EnvironmentId.make("environment-watch"),
        requestNamespace: "provider-session-steward",
        thread: {
          threadId: STEWARD,
          providerSessionId: "provider-session-steward",
          providerInstanceId: CODEX,
        },
        client: undefined,
        capabilities: new Set(["command-center"] as const),
        issuedAt: 0,
      } satisfies McpInvocationScope;
      const call = <A, E>(
        scope: McpInvocationScope,
        effect: Effect.Effect<
          A,
          E,
          | McpInvocationContext
          | ThreadManagement.ThreadManagementService
          | ExowattThreadWatch.ExowattThreadWatch
        >,
      ) =>
        effect.pipe(
          Effect.provide(
            Layer.mergeAll(
              h.context,
              Layer.succeed(McpInvocationContext, scope),
              Layer.succeed(ExowattThreadWatch.ExowattThreadWatch, service),
            ),
          ),
        );

      const watched = yield* call(
        asThread,
        threadsHandlers.thread_watch({ threadIds: [ALPHA], stallMinutes: 5 }),
      );
      assert.deepStrictEqual(
        watched.watches.map((watch) => [watch.threadId, watch.state, watch.stallMinutes]),
        [[ALPHA, "running", 5]],
      );
      const listed = yield* call(asThread, threadsHandlers.thread_watch({}));
      assert.deepStrictEqual(listed, watched);

      const self = yield* call(
        asThread,
        threadsHandlers.thread_watch({ threadIds: [STEWARD] }),
      ).pipe(Effect.flip);
      assert.include(self.detail, "cannot watch itself");
      const asAlpha = { ...asThread, thread: { ...asThread.thread, threadId: ALPHA } };
      const mutual = yield* call(
        asAlpha,
        threadsHandlers.thread_watch({ threadIds: [STEWARD] }),
      ).pipe(Effect.flip);
      assert.include(mutual.detail, "wake each other in a loop");
      const session = makeEnvironmentSessionScope({
        environmentId: EnvironmentId.make("environment-watch"),
        sessionId: "session-agent" as never,
        subject: "claude-code",
        issuedAt: 0,
      });
      const noThread = yield* call(
        session,
        threadsHandlers.thread_watch({ threadIds: [ALPHA] }),
      ).pipe(Effect.flip);
      assert.include(noThread.detail, "only a thread can watch");

      const empty = yield* call(asThread, threadsHandlers.thread_unwatch({})).pipe(Effect.flip);
      assert.include(empty.detail, "all: true");
      const after = yield* call(asThread, threadsHandlers.thread_unwatch({ all: true }));
      assert.deepStrictEqual(after.watches, []);
      yield* transition(service, h.setShell, finished(ALPHA, "Done."));
      yield* TestClock.adjust("1 minute");
      assert.deepStrictEqual(yield* h.wakeTexts, []);
    }).pipe(Effect.scoped),
  );
});
