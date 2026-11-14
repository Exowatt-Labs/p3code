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
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { McpInvocationContext, type McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { makeEnvironmentSessionScope } from "../mcp/McpToolVisibility.ts";
import { threadsHandlers } from "../mcp/toolkits/threads/handlers.ts";
import {
  OrchestratorCommandPreviouslyRejectedError,
  OrchestratorDispatchError,
} from "../orchestration-v2/Orchestrator.ts";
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

/** As production builds it: shells carry no message, the reply lives in the thread records. */
const finished = (id: ThreadId, run = `run-${id}`) =>
  shell(id, { status: "completed", activityRunStatus: null, latestRunId: RunId.make(run) });

interface RecordsCall {
  readonly threadId: ThreadId;
  readonly fields: ReadonlyArray<string>;
  readonly runIds: ReadonlyArray<RunId> | undefined;
}

const event = (threadId: ThreadId, type = "run.updated") => ({ type, threadId });

/** One sqlite database per test, shared by every reactor the test builds (a "restart"). */
const makeHarness = Effect.fn("makeThreadWatchHarness")(function* () {
  const shells = yield* Ref.make(
    new Map([STEWARD, ALPHA, BETA].map((id) => [id, shell(id)] as const)),
  );
  const wakes = yield* Queue.unbounded<OrchestrationV2ServerCommand>();
  /** Assistant messages by run, as the projection's message records hold them. */
  const replies = yield* Ref.make(new Map<RunId, string>());
  const recordsCalls = yield* Ref.make<ReadonlyArray<RecordsCall>>([]);
  /** Threads whose shell read fails, as a projection read error. */
  const failing = yield* Ref.make(new Set<ThreadId>());
  /** When set, a wake dispatch signals `entered` and then waits for `release`. */
  const gate = yield* Ref.make<Gate | null>(null);
  /** When set, the next reply read waits on it. */
  const recordsGate = yield* Ref.make<Gate | null>(null);
  /** When set, the next shell read of `threadId` waits on it. */
  const shellGate = yield* Ref.make<(Gate & { readonly threadId: ThreadId }) | null>(null);
  /** Wake dispatches that fail before one succeeds. */
  const dispatchFailures = yield* Ref.make(0);
  const dispatchedIds = yield* Ref.make<ReadonlyArray<string>>([]);
  /** Wake dispatches whose planning fails, recording a rejected receipt as the orchestrator does. */
  const planningFailures = yield* Ref.make(0);
  const rejectedIds = yield* Ref.make(new Set<string>());
  /** When set, the next watch row write waits on it. */
  const upsertGate = yield* Ref.make<Gate | null>(null);
  /** Live domain events; like production, a subscriber sees only events after it subscribes. */
  const domainEvents = yield* PubSub.unbounded<{ type: string; threadId: ThreadId }>();
  /** Completing `broken` fails the current domain-event subscription; `ended` marks it closed. */
  const makeBreak = Effect.gen(function* () {
    return {
      started: yield* Deferred.make<void>(),
      broken: yield* Deferred.make<void>(),
      ended: yield* Deferred.make<void>(),
    };
  });
  const streamBreak = yield* Ref.make(yield* makeBreak);
  /** Stored-watch reads that fail before one succeeds. */
  const listFailures = yield* Ref.make(0);
  const threads = Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadShell: (threadId) =>
      Ref.get(shellGate).pipe(
        Effect.flatMap((held) =>
          held === null || held.threadId !== threadId
            ? Effect.void
            : Ref.set(shellGate, null).pipe(Effect.andThen(pass(held))),
        ),
        Effect.andThen(Ref.get(failing)),
        Effect.flatMap((ids) =>
          ids.has(threadId)
            ? Effect.fail(new Error("projection read failed") as never)
            : Ref.get(shells).pipe(Effect.map((map) => map.get(threadId) ?? null)),
        ),
      ),
    getProjectThreadRecords: ((
      input: { threadId: ThreadId },
      fields: ReadonlyArray<string>,
      filter?: { messageRunIds?: ReadonlyArray<RunId> },
    ) =>
      Ref.update(recordsCalls, (calls) => [
        ...calls,
        { threadId: input.threadId, fields, runIds: filter?.messageRunIds },
      ]).pipe(
        Effect.andThen(
          Ref.getAndSet(recordsGate, null).pipe(
            Effect.flatMap((held) => (held === null ? Effect.void : pass(held))),
          ),
        ),
        Effect.andThen(Ref.get(replies)),
        Effect.map((byRun) => ({
          runtimeRequests: [],
          turnItems: [],
          messages: (filter?.messageRunIds ?? []).flatMap((runId) => {
            const text = byRun.get(runId);
            return text === undefined
              ? []
              : [{ id: MessageId.make(`message-${runId}`), role: "assistant", runId, text }];
          }),
        })),
      )) as never,
    dispatch: (command) =>
      Ref.get(gate).pipe(
        Effect.flatMap((held) => (held === null ? Effect.void : pass(held))),
        Effect.andThen(
          Ref.update(dispatchedIds, (ids) => [
            ...ids,
            (command as { commandId: string }).commandId,
          ]),
        ),
        Effect.andThen(Ref.get(rejectedIds)),
        Effect.flatMap((rejected) =>
          rejected.has(command.commandId)
            ? Effect.fail(
                new OrchestratorCommandPreviouslyRejectedError({
                  commandId: command.commandId,
                  commandType: command.type,
                  detail: "planning failed",
                }) as never,
              )
            : Ref.getAndUpdate(planningFailures, (n) => Math.max(0, n - 1)),
        ),
        Effect.flatMap((failures) =>
          failures > 0
            ? Ref.update(rejectedIds, (ids) => new Set(ids).add(command.commandId)).pipe(
                Effect.andThen(
                  Effect.fail(
                    new OrchestratorDispatchError({
                      commandId: command.commandId,
                      commandType: command.type,
                      cause: "planning failed",
                    }) as never,
                  ),
                ),
              )
            : Ref.getAndUpdate(dispatchFailures, (n) => Math.max(0, n - 1)),
        ),
        Effect.flatMap((failures) =>
          failures > 0
            ? Effect.fail(new Error("provider instance disabled") as never)
            : Queue.offer(wakes, command),
        ),
        Effect.as({ sequence: 1, storedEvents: [] } as never),
      ),
    streamDomainEvents: Stream.unwrap(
      Ref.get(streamBreak).pipe(
        Effect.tap(({ started }) => Deferred.succeed(started, undefined)),
        Effect.map(({ broken, ended }) =>
          Stream.merge(
            Stream.fromPubSub(domainEvents),
            Stream.fromEffect(Deferred.await(broken)).pipe(
              Stream.flatMap(() => Stream.fail(new Error("event stream failed"))),
            ),
          ).pipe(Stream.ensuring(Deferred.succeed(ended, undefined))),
        ),
      ),
    ) as never,
  });
  const store = yield* Layer.build(
    ExowattThreadWatchStore.layer.pipe(
      Layer.provideMerge(Layer.effectDiscard(runMigrations())),
      Layer.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
      Layer.provide(NodeCrypto.layer),
    ),
  );
  const realStore = Context.get(store, ExowattThreadWatchStore.ExowattThreadWatchStore);
  const gatedStore = Layer.succeed(ExowattThreadWatchStore.ExowattThreadWatchStore, {
    ...realStore,
    list: () =>
      Ref.getAndUpdate(listFailures, (n) => Math.max(0, n - 1)).pipe(
        Effect.flatMap((failures) =>
          failures > 0
            ? Effect.fail(
                new ExowattThreadWatchStore.ExowattThreadWatchStoreError({
                  operation: "list watches",
                }),
              )
            : realStore.list(),
        ),
      ),
    upsert: (row) =>
      Ref.getAndSet(upsertGate, null).pipe(
        Effect.flatMap((held) => (held === null ? Effect.void : pass(held))),
        Effect.andThen(realStore.upsert(row)),
      ),
  });
  const context = Layer.merge(threads, gatedStore);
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
  /** The thread finishes `run` with `said` as its final assistant message. */
  const finish = (
    service: ExowattThreadWatch.ExowattThreadWatch["Service"],
    id: ThreadId,
    said: string,
    run = `run-${id}`,
  ) =>
    Ref.update(replies, (map) => new Map(map).set(RunId.make(run), said)).pipe(
      Effect.andThen(transition(service, setShell, finished(id, run))),
    );
  /** Fails the live subscription; the next one subscribes cleanly. */
  const breakStream = Effect.gen(function* () {
    yield* Deferred.await((yield* Ref.get(streamBreak)).started);
    const current = yield* Ref.getAndSet(streamBreak, yield* makeBreak);
    yield* Deferred.succeed(current.broken, undefined);
    yield* Deferred.await(current.ended);
  });
  return {
    boot,
    breakStream,
    listFailures,
    setShell,
    finish,
    wakes,
    wakeTexts,
    context,
    recordsCalls,
    failing,
    gate,
    recordsGate,
    shellGate,
    dispatchFailures,
    dispatchedIds,
    planningFailures,
    upsertGate,
    domainEvents,
  };
});

interface Gate {
  readonly entered: Deferred.Deferred<void>;
  readonly release: Deferred.Deferred<void>;
}

const pass = (held: Gate) =>
  Deferred.succeed(held.entered, undefined).pipe(Effect.andThen(Deferred.await(held.release)));

const makeGate = Effect.gen(function* () {
  return { entered: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() };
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

      yield* h.finish(service, ALPHA, "Opened the PR.");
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
        yield* h.finish(service, ALPHA, `Pass ${run}.`, `run-${run}`);
        yield* TestClock.adjust("4 seconds");
      }
      const texts = yield* h.wakeTexts;
      assert.strictEqual(texts.length, 1);
      // The latest report per thread and kind wins.
      assert.include(texts[0], "Pass 7.");
      assert.notInclude(texts[0], "Pass 6.");
      // The reply is read once, at delivery, for the run being reported.
      assert.deepStrictEqual(yield* Ref.get(h.recordsCalls), [
        { threadId: ALPHA, fields: ["messages"], runIds: [RunId.make("run-7")] },
      ]);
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

  it.effect("a report that arrives while a wake is being delivered is delivered next", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const service = yield* h.boot();
      yield* service.watch({ watcherThreadId: STEWARD, threadIds: [ALPHA, BETA], stallMinutes: 0 });
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      yield* Ref.set(h.gate, { entered, release });

      yield* h.finish(service, ALPHA, "First.");
      yield* TestClock.adjust("5 seconds");
      yield* Deferred.await(entered);
      yield* h.finish(service, BETA, "Second.");
      yield* Ref.set(h.gate, null);
      yield* Deferred.succeed(release, undefined);

      const first = yield* Queue.take(h.wakes);
      assert.include((first as { text: string }).text, "First.");
      yield* TestClock.adjust("5 seconds");
      const second = yield* Queue.take(h.wakes);
      assert.include((second as { text: string }).text, "Second.");
    }).pipe(Effect.scoped),
  );

  it.effect("a failed shell read keeps the watches and is retried, never treated as deleted", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const service = yield* h.boot();
      yield* service.watch({ watcherThreadId: STEWARD, threadIds: [ALPHA], stallMinutes: 0 });
      const store = yield* ExowattThreadWatchStore.ExowattThreadWatchStore.pipe(
        Effect.provide(h.context),
      );

      yield* Ref.set(h.failing, new Set([ALPHA]));
      yield* service.handle(event(ALPHA));
      yield* service.drain;
      // A restart while the read still fails keeps them too.
      const restarted = yield* h.boot();
      yield* restarted.drain;
      assert.deepStrictEqual(
        (yield* restarted.list(STEWARD)).map((row) => row.watchedThreadId),
        [ALPHA],
      );
      assert.strictEqual((yield* store.list()).length, 1);

      // The watcher's read failing at delivery puts the batch back for the next attempt.
      yield* Ref.set(h.failing, new Set([STEWARD]));
      yield* h.finish(restarted, ALPHA, "Done.");
      yield* TestClock.adjust("5 seconds");
      assert.deepStrictEqual(yield* h.wakeTexts, []);
      yield* Ref.set(h.failing, new Set());
      yield* TestClock.adjust("5 seconds");
      const [wake] = yield* h.wakeTexts;
      assert.include(wake, "Done.");
      assert.strictEqual((yield* store.list()).length, 1);
    }).pipe(Effect.scoped),
  );

  it.effect("a failed wake is retried under the same ids and delivered exactly once", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const service = yield* h.boot();
      yield* service.watch({ watcherThreadId: STEWARD, threadIds: [ALPHA], stallMinutes: 0 });
      yield* Ref.set(h.dispatchFailures, 1);

      yield* h.finish(service, ALPHA, "Done.");
      yield* TestClock.adjust("5 seconds");
      assert.deepStrictEqual(yield* h.wakeTexts, []);
      yield* TestClock.adjust("5 seconds");
      const texts = yield* h.wakeTexts;
      assert.strictEqual(texts.length, 1);
      assert.include(texts[0], "Done.");
      const ids = yield* Ref.get(h.dispatchedIds);
      assert.strictEqual(ids.length, 2);
      assert.strictEqual(ids[0], ids[1]);

      yield* TestClock.adjust("10 minutes");
      assert.deepStrictEqual(yield* h.wakeTexts, []);
    }).pipe(Effect.scoped),
  );

  it.effect("a worker that finishes while watches are being restored is still reported", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      yield* Effect.scoped(
        h.boot().pipe(
          Effect.flatMap((service) =>
            service.watch({
              watcherThreadId: STEWARD,
              threadIds: [ALPHA, BETA],
              stallMinutes: 0,
            }),
          ),
        ),
      );
      // Restoration stalls on BETA, after ALPHA's baseline is read.
      const held = yield* makeGate;
      yield* Ref.set(h.shellGate, { ...held, threadId: BETA });
      const restarted = yield* Effect.forkChild(h.boot());
      yield* Deferred.await(held.entered);
      yield* h.setShell(finished(ALPHA));
      yield* PubSub.publish(h.domainEvents, event(ALPHA));
      yield* Deferred.succeed(held.release, undefined);
      const service = yield* Fiber.join(restarted);
      yield* TestClock.adjust("1 second");
      yield* service.drain;
      yield* TestClock.adjust("5 seconds");
      const texts = yield* h.wakeTexts;
      assert.strictEqual(texts.length, 1);
      assert.include(texts[0], `finished: "Worker ${ALPHA}"`);
    }).pipe(Effect.scoped),
  );

  it.effect("unwatching while a wake's reply is being read delivers no wake", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const service = yield* h.boot();
      yield* service.watch({ watcherThreadId: STEWARD, threadIds: [ALPHA], stallMinutes: 0 });
      const held = yield* makeGate;
      yield* Ref.set(h.recordsGate, held);

      yield* h.finish(service, ALPHA, "Done.");
      yield* TestClock.adjust("5 seconds");
      yield* Deferred.await(held.entered);
      yield* service.unwatch({ watcherThreadId: STEWARD, threadIds: [ALPHA] });
      yield* Deferred.succeed(held.release, undefined);
      yield* TestClock.adjust("1 minute");
      assert.deepStrictEqual(yield* h.wakeTexts, []);
      assert.deepStrictEqual(yield* Ref.get(h.dispatchedIds), []);
    }).pipe(Effect.scoped),
  );

  it.effect("re-watching an unwatched thread starts from a fresh read, not its old state", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const service = yield* h.boot();
      yield* service.watch({ watcherThreadId: STEWARD, threadIds: [ALPHA], stallMinutes: 15 });
      yield* service.unwatch({ watcherThreadId: STEWARD, threadIds: [ALPHA] });
      // It finishes while nobody watches it.
      yield* h.finish(service, ALPHA, "Done.");
      yield* service.watch({ watcherThreadId: STEWARD, threadIds: [ALPHA], stallMinutes: 15 });

      yield* TestClock.adjust("16 minutes");
      assert.deepStrictEqual(yield* h.wakeTexts, []);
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
      yield* h.finish(restarted, BETA, "Done.");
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

  it.effect("a failed read during evaluation is retried on a timer, without another event", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const service = yield* h.boot();
      yield* service.watch({ watcherThreadId: STEWARD, threadIds: [ALPHA], stallMinutes: 0 });

      // The worker's last event lands while the projection read fails; it emits nothing more.
      yield* Ref.set(h.failing, new Set([ALPHA]));
      yield* h.finish(service, ALPHA, "Done.");
      yield* Ref.set(h.failing, new Set());
      yield* TestClock.adjust("5 seconds");
      yield* service.drain;
      yield* TestClock.adjust("5 seconds");
      const texts = yield* h.wakeTexts;
      assert.strictEqual(texts.length, 1);
      assert.include(texts[0], "Done.");
    }).pipe(Effect.scoped),
  );

  it.effect("a wake whose command was rejected is retried under fresh ids", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const service = yield* h.boot();
      yield* service.watch({ watcherThreadId: STEWARD, threadIds: [ALPHA], stallMinutes: 0 });
      yield* Ref.set(h.planningFailures, 1);

      yield* h.finish(service, ALPHA, "Done.");
      yield* TestClock.adjust("1 minute");
      const texts = yield* h.wakeTexts;
      assert.strictEqual(texts.length, 1);
      assert.include(texts[0], "Done.");
      // The ambiguous failure keeps its id; the replay is refused as rejected, so the next try is new.
      const ids = yield* Ref.get(h.dispatchedIds);
      assert.strictEqual(ids.length, 3);
      assert.strictEqual(ids[0], ids[1]);
      assert.notStrictEqual(ids[2], ids[1]);
    }).pipe(Effect.scoped),
  );

  it.effect("a thread that finishes at the stall boundary is reported finished, not stalled", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const service = yield* h.boot();
      yield* service.watch({ watcherThreadId: STEWARD, threadIds: [ALPHA], stallMinutes: 15 });

      yield* TestClock.adjust("14 minutes");
      yield* TestClock.adjust("50 seconds");
      // It finishes, but its event is not evaluated before the stall check runs.
      yield* h.setShell(finished(ALPHA));
      yield* TestClock.adjust("10 seconds");
      yield* service.handle(event(ALPHA));
      yield* service.drain;
      yield* TestClock.adjust("5 seconds");
      const texts = yield* h.wakeTexts;
      assert.strictEqual(texts.length, 1);
      assert.include(texts[0], `finished: "Worker ${ALPHA}"`);
      assert.notInclude(texts[0], "stalled");
    }).pipe(Effect.scoped),
  );

  it.effect("a watch being registered as its target is archived does not survive it", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const service = yield* h.boot();
      const store = yield* ExowattThreadWatchStore.ExowattThreadWatchStore.pipe(
        Effect.provide(h.context),
      );
      const held = yield* makeGate;
      yield* Ref.set(h.upsertGate, held);

      const watching = yield* Effect.forkChild(
        Effect.exit(
          service.watch({ watcherThreadId: STEWARD, threadIds: [ALPHA], stallMinutes: 0 }),
        ),
      );
      yield* Deferred.await(held.entered);
      yield* h.setShell(shell(ALPHA, { archivedAt: NOW }));
      const archiving = yield* Effect.forkChild(service.handle(event(ALPHA, "thread.archived")), {
        startImmediately: true,
      });
      yield* Deferred.succeed(held.release, undefined);
      yield* Fiber.join(watching);
      yield* Fiber.join(archiving);
      assert.deepStrictEqual(yield* service.list(STEWARD), []);
      assert.deepStrictEqual(yield* store.list(), []);
    }).pipe(Effect.scoped),
  );

  it.effect("watches registered concurrently cannot close a cycle", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const service = yield* h.boot();
      const held = yield* makeGate;
      yield* Ref.set(h.upsertGate, held);
      // The second call starts while the first is suspended writing its row.
      const first = yield* Effect.forkChild(
        Effect.exit(
          service.watch({ watcherThreadId: STEWARD, threadIds: [ALPHA], stallMinutes: 0 }),
        ),
        { startImmediately: true },
      );
      yield* Deferred.await(held.entered);
      const second = yield* Effect.forkChild(
        Effect.exit(
          service.watch({ watcherThreadId: ALPHA, threadIds: [STEWARD], stallMinutes: 0 }),
        ),
        { startImmediately: true },
      );
      yield* Effect.yieldNow;
      yield* Deferred.succeed(held.release, undefined);
      const won = yield* Fiber.join(first);
      const lost = yield* Fiber.join(second);
      assert.strictEqual(won._tag, "Success");
      assert.strictEqual(lost._tag, "Failure");
      const refused = lost._tag === "Failure" ? Cause.findErrorOption(lost.cause) : Option.none();
      assert.strictEqual(
        Option.map(refused, (error) => error._tag).pipe(Option.getOrUndefined),
        "ExowattThreadWatchRefusedError",
      );
      assert.deepStrictEqual(yield* service.list(ALPHA), []);
    }).pipe(Effect.scoped),
  );

  it.effect("re-watching while a wake's reply is read does not deliver the old report", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const service = yield* h.boot();
      yield* service.watch({ watcherThreadId: STEWARD, threadIds: [ALPHA], stallMinutes: 0 });
      const held = yield* makeGate;
      yield* Ref.set(h.recordsGate, held);

      yield* h.finish(service, ALPHA, "Done.");
      yield* TestClock.adjust("5 seconds");
      yield* Deferred.await(held.entered);
      yield* service.unwatch({ watcherThreadId: STEWARD, threadIds: [ALPHA] });
      yield* service.watch({ watcherThreadId: STEWARD, threadIds: [ALPHA], stallMinutes: 0 });
      yield* Deferred.succeed(held.release, undefined);
      yield* TestClock.adjust("1 minute");
      assert.deepStrictEqual(yield* h.wakeTexts, []);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "a wake with an unknown outcome is retried alone under its ids; newer reports wait",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const service = yield* h.boot();
        yield* service.watch({
          watcherThreadId: STEWARD,
          threadIds: [ALPHA, BETA],
          stallMinutes: 0,
        });
        yield* Ref.set(h.dispatchFailures, 1);

        yield* h.finish(service, ALPHA, "First.");
        yield* TestClock.adjust("5 seconds");
        assert.deepStrictEqual(yield* h.wakeTexts, []);
        // The first dispatch may have committed; a report arriving now must not join it.
        yield* h.finish(service, BETA, "Second.");
        yield* TestClock.adjust("5 seconds");
        const texts = yield* h.wakeTexts;
        assert.strictEqual(texts.length, 2);
        assert.include(texts[0], "First.");
        assert.notInclude(texts[0], "Second.");
        assert.include(texts[1], "Second.");
        assert.notInclude(texts[1], "First.");
        const ids = yield* Ref.get(h.dispatchedIds);
        assert.strictEqual(ids.length, 3);
        assert.strictEqual(ids[1], ids[0]);
        assert.notStrictEqual(ids[2], ids[0]);

        yield* TestClock.adjust("10 minutes");
        assert.deepStrictEqual(yield* h.wakeTexts, []);
      }).pipe(Effect.scoped),
  );

  it.effect("a failed load of the stored watches is retried; tools say so meanwhile", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      yield* Effect.scoped(
        h
          .boot()
          .pipe(
            Effect.flatMap((service) =>
              service.watch({ watcherThreadId: STEWARD, threadIds: [ALPHA], stallMinutes: 0 }),
            ),
          ),
      );
      yield* Ref.set(h.listFailures, 2);
      const restarted = yield* h.boot();
      const listing = yield* Effect.forkChild(Effect.exit(restarted.list(STEWARD)), {
        startImmediately: true,
      });
      yield* TestClock.adjust("10 seconds");
      const early = yield* Fiber.join(listing);
      assert.strictEqual(early._tag, "Failure");
      const unavailable =
        early._tag === "Failure" ? Cause.findErrorOption(early.cause) : Option.none();
      assert.strictEqual(
        Option.map(unavailable, (error) => error._tag).pipe(Option.getOrUndefined),
        "ExowattThreadWatchUnavailableError",
      );

      // Second retry lands 5s + 10s after boot.
      yield* TestClock.adjust("5 seconds");
      assert.deepStrictEqual(
        (yield* restarted.list(STEWARD)).map((row) => row.watchedThreadId),
        [ALPHA],
      );
      yield* restarted.drain;
      yield* h.setShell(finished(ALPHA));
      yield* PubSub.publish(h.domainEvents, event(ALPHA));
      yield* TestClock.adjust("1 second");
      yield* restarted.drain;
      yield* TestClock.adjust("5 seconds");
      const texts = yield* h.wakeTexts;
      assert.strictEqual(texts.length, 1);
      assert.include(texts[0], `finished: "Worker ${ALPHA}"`);
    }).pipe(Effect.scoped),
  );

  it.effect("a worker that finishes while the event stream is down is reported on reconnect", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const service = yield* h.boot();
      yield* service.watch({ watcherThreadId: STEWARD, threadIds: [ALPHA], stallMinutes: 0 });

      yield* h.breakStream;
      // Its only event is published while nothing is subscribed.
      yield* h.setShell(finished(ALPHA));
      yield* PubSub.publish(h.domainEvents, event(ALPHA));
      yield* TestClock.adjust("1 second");
      yield* service.drain;
      yield* TestClock.adjust("5 seconds");
      const texts = yield* h.wakeTexts;
      assert.strictEqual(texts.length, 1);
      assert.include(texts[0], `finished: "Worker ${ALPHA}"`);

      // The new subscription is live.
      yield* h.setShell(shell(ALPHA, { latestRunId: RunId.make("run-2") }));
      yield* PubSub.publish(h.domainEvents, event(ALPHA));
      yield* TestClock.adjust("1 second");
      yield* h.setShell(finished(ALPHA, "run-2"));
      yield* PubSub.publish(h.domainEvents, event(ALPHA));
      yield* TestClock.adjust("1 second");
      yield* service.drain;
      yield* TestClock.adjust("5 seconds");
      assert.strictEqual((yield* h.wakeTexts).length, 1);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "a watcher archived while the event stream is down loses its watches on reconnect",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const service = yield* h.boot();
        yield* service.watch({ watcherThreadId: STEWARD, threadIds: [ALPHA], stallMinutes: 0 });

        yield* h.breakStream;
        yield* h.setShell(shell(STEWARD, { archivedAt: NOW }));
        yield* PubSub.publish(h.domainEvents, event(STEWARD, "thread.archived"));
        yield* TestClock.adjust("1 second");
        yield* service.drain;
        assert.deepStrictEqual(yield* service.list(STEWARD), []);
        const store = yield* ExowattThreadWatchStore.ExowattThreadWatchStore.pipe(
          Effect.provide(h.context),
        );
        assert.deepStrictEqual(yield* store.list(), []);
      }).pipe(Effect.scoped),
  );

  it.effect("a failed read at watch time is retried on a timer, so a finish is still seen", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const service = yield* h.boot();
      // Let startup restoration finish first; it baselines whatever is watched by then.
      yield* TestClock.adjust("1 millis");
      yield* Ref.set(h.failing, new Set([ALPHA]));
      yield* service.watch({ watcherThreadId: STEWARD, threadIds: [ALPHA], stallMinutes: 0 });
      // It finishes with no further event; only the timed retry can see it.
      yield* h.setShell(finished(ALPHA));
      yield* Ref.set(h.failing, new Set());
      yield* TestClock.adjust("10 seconds");
      yield* service.drain;
      yield* TestClock.adjust("5 seconds");
      const texts = yield* h.wakeTexts;
      assert.strictEqual(texts.length, 1);
      assert.include(texts[0], `finished: "Worker ${ALPHA}"`);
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
      // A longer cycle loops just the same: STEWARD → ALPHA → BETA → STEWARD.
      yield* call(asAlpha, threadsHandlers.thread_watch({ threadIds: [BETA] }));
      const asBeta = { ...asThread, thread: { ...asThread.thread, threadId: BETA } };
      const cycle = yield* call(
        asBeta,
        threadsHandlers.thread_watch({ threadIds: [STEWARD] }),
      ).pipe(Effect.flip);
      assert.include(cycle.detail, "wake each other in a loop");
      assert.deepStrictEqual(yield* service.list(BETA), []);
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
      yield* h.finish(service, ALPHA, "Done.");
      yield* TestClock.adjust("1 minute");
      assert.deepStrictEqual(yield* h.wakeTexts, []);
    }).pipe(Effect.scoped),
  );
});
