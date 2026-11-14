// exowatt: `thread_watch` — a coordinator thread watches other threads and is woken with ONE
// coalesced report when they reach a milestone (finished / needs-you / failed, the same notion
// `thread_listen` uses) or stall. Each wake re-sends the watcher's whole prompt, so reports are
// batched per watcher: flushed once the batch is quiet for BATCH_QUIET_MS or BATCH_MAX_MS old.
// Watches persist in `exowatt_thread_watches`; pending batches are in memory only.
// @effect-diagnostics-next-line nodeBuiltinImport:off -- synchronous ids for wake commands and messages.
import * as NodeCrypto from "node:crypto";

import {
  CommandId,
  MessageId,
  type OrchestrationV2Notification,
  type OrchestrationV2ThreadShell,
  THREADS_WATCH_DEFAULT_STALL_MINUTES,
  ThreadId,
  type ThreadsThreadState,
} from "@t3tools/contracts";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import {
  readThreadsPendingRequests,
  threadsListenSummary,
  threadsMilestone,
  threadsThreadState,
  threadsThreadStatus,
} from "../mcp/toolkits/threads/threadState.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../serverActivation.ts";
import {
  ExowattThreadWatchStore,
  type ExowattThreadWatchStoreError,
  type ThreadWatchRow,
} from "./ExowattThreadWatchStore.ts";

/** A batch is flushed once no report has joined it for this long… */
const THREAD_WATCH_BATCH_QUIET_MS = 5_000;
/** …or once its first report is this old, whichever comes first. */
const THREAD_WATCH_BATCH_MAX_MS = 30_000;
/** How often running watched threads are checked for a stall. In-memory only. */
const STALL_CHECK_MS = 30_000;
const SNIPPET_LENGTH = 500;
const LINE_LENGTH = 700;

type ThreadWatchReportKind = "finished" | "needs-you" | "failed" | "stalled";

interface ThreadWatchReport {
  readonly threadId: ThreadId;
  readonly kind: ThreadWatchReportKind;
  /** One line: kind, title and what the watcher needs to act on. */
  readonly line: string;
}

interface Observed {
  readonly state: ThreadsThreadState;
  /** Milestone plus the run and request it is about; a change is a new report. */
  readonly signature: string | null;
  readonly lastActivityAt: number;
  /** Watchers already told about the current stall. */
  readonly stalledFor: ReadonlySet<ThreadId>;
}

interface Batch {
  readonly firstAt: number;
  readonly lastAt: number;
  readonly reports: ReadonlyMap<string, ThreadWatchReport>;
}

function clip(text: string, length: number): string {
  const flat = text.replaceAll(/\s+/g, " ").trim();
  if (flat.length <= length) return flat;
  // Half an emoji serializes to a lone surrogate escape, which provider JSON parsers reject.
  const last = flat.charCodeAt(length - 2);
  const end = last >= 0xd800 && last <= 0xdbff ? length - 2 : length - 1;
  return `${flat.slice(0, end)}…`;
}

const signatureOf = (shell: OrchestrationV2ThreadShell, state: ThreadsThreadState) => {
  const milestone = threadsMilestone(state);
  return milestone === null
    ? null
    : `${milestone} ${shell.latestRunId ?? ""} ${shell.pendingRuntimeRequest?.id ?? ""}`;
};

/** The one wake a watcher gets for a batch. */
function threadWatchMessage(reports: ReadonlyArray<ThreadWatchReport>): {
  readonly text: string;
  readonly notification: OrchestrationV2Notification;
} {
  const count = reports.length;
  const text = [
    `[thread watch] ${count} thread ${count === 1 ? "update" : "updates"}`,
    ...reports.map((report) => `- ${report.line}`),
    "",
    "These are reports from threads you watch, not messages from the user. Read a thread with thread_transcript (or t3_thread_read), reply with thread_forward (or t3_thread_send) and answer a pending request with thread_respond. Watches stay on, including on finished threads, until you call thread_unwatch; end your turn and T3 Code wakes you on the next update.",
  ].join("\n");
  const kinds = [...new Set(reports.map((report) => report.kind))];
  return {
    text,
    notification: {
      source: { kind: "monitor" },
      outcome: kinds.includes("failed")
        ? "failed"
        : kinds.every((kind) => kind === "finished")
          ? "completed"
          : "updated",
      summary: `Watched ${count === 1 ? "thread" : "threads"}: ${kinds.join(", ")}`,
    },
  };
}

interface WatchEvent {
  readonly type: string;
  readonly threadId?: ThreadId | null | undefined;
}

export class ExowattThreadWatch extends Context.Service<
  ExowattThreadWatch,
  {
    /** Watch (or re-watch with new options) these threads; returns the watcher's watches. */
    readonly watch: (input: {
      readonly watcherThreadId: ThreadId;
      readonly threadIds: ReadonlyArray<ThreadId>;
      readonly stallMinutes: number | undefined;
    }) => Effect.Effect<ReadonlyArray<ThreadWatchRow>, ExowattThreadWatchStoreError>;
    readonly unwatch: (input: {
      readonly watcherThreadId: ThreadId;
      readonly threadIds: ReadonlyArray<ThreadId> | "all";
    }) => Effect.Effect<ReadonlyArray<ThreadWatchRow>, ExowattThreadWatchStoreError>;
    readonly list: (watcherThreadId: ThreadId) => Effect.Effect<ReadonlyArray<ThreadWatchRow>>;
    /** Feed one domain event; `start` feeds the live stream. */
    readonly handle: (event: WatchEvent) => Effect.Effect<void>;
    /** Wait until every handled event has been evaluated. */
    readonly drain: Effect.Effect<void>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/exowattThreadWatch/ExowattThreadWatch") {}

const logFailure =
  (message: string, fields: Record<string, unknown>) =>
  <E>(cause: Cause.Cause<E>): Effect.Effect<void> =>
    Cause.hasInterruptsOnly(cause)
      ? Effect.interrupt
      : Effect.logWarning(message, { ...fields, cause });

export const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const store = yield* ExowattThreadWatchStore;

  const watches = new Map<ThreadId, Map<ThreadId, ThreadWatchRow>>();
  const observed = new Map<ThreadId, Observed>();
  const batches = new Map<ThreadId, Batch>();
  const flushing = new Set<ThreadId>();
  /** Threads queued for one re-read; a streaming run's burst of events costs one. */
  const dirty = new Set<ThreadId>();
  const scope = yield* Scope.Scope;

  for (const row of yield* store.list().pipe(Effect.orElseSucceed(() => []))) {
    const own = watches.get(row.watcherThreadId) ?? new Map<ThreadId, ThreadWatchRow>();
    own.set(row.watchedThreadId, row);
    watches.set(row.watcherThreadId, own);
  }

  const rowsOf = (watcherThreadId: ThreadId): ReadonlyArray<ThreadWatchRow> => [
    ...(watches.get(watcherThreadId)?.values() ?? []),
  ];
  const watchersOf = (threadId: ThreadId) =>
    [...watches.values()].flatMap((own) => {
      const row = own.get(threadId);
      return row === undefined || row.watcherThreadId === threadId ? [] : [row];
    });
  const isWatched = (threadId: ThreadId) => [...watches.values()].some((own) => own.has(threadId));

  const readShell = (threadId: ThreadId) =>
    threads.getThreadShell(threadId).pipe(
      Effect.map((shell) => (shell === null || shell.deletedAt !== null ? null : shell)),
      Effect.orElseSucceed(() => null),
    );

  const baseline = Effect.fn("ExowattThreadWatch.baseline")(function* (threadId: ThreadId) {
    if (observed.has(threadId)) return;
    const shell = yield* readShell(threadId);
    if (shell === null) return;
    const state = threadsThreadState(shell);
    observed.set(threadId, {
      state,
      signature: signatureOf(shell, state),
      lastActivityAt: yield* Clock.currentTimeMillis,
      stalledFor: new Set(),
    });
  });

  const forgetReports = (
    drop: (report: ThreadWatchReport) => boolean,
    watcherThreadId?: ThreadId,
  ) => {
    for (const [watcher, batch] of batches) {
      if (watcherThreadId !== undefined && watcher !== watcherThreadId) continue;
      const kept = new Map([...batch.reports].filter(([, report]) => !drop(report)));
      if (kept.size === 0) batches.delete(watcher);
      else batches.set(watcher, { ...batch, reports: kept });
    }
  };

  /** A deleted or archived thread leaves every watch it is on, as watcher or watched. */
  const dropThread = Effect.fn("ExowattThreadWatch.dropThread")(function* (threadId: ThreadId) {
    const had = watches.has(threadId) || isWatched(threadId);
    watches.delete(threadId);
    for (const [watcher, own] of watches) {
      own.delete(threadId);
      if (own.size === 0) watches.delete(watcher);
    }
    observed.delete(threadId);
    batches.delete(threadId);
    forgetReports((report) => report.threadId === threadId);
    if (had) yield* store.removeThread(threadId).pipe(Effect.ignore);
  });

  const deliver = Effect.fn("ExowattThreadWatch.deliver")(function* (
    watcherThreadId: ThreadId,
    reports: ReadonlyArray<ThreadWatchReport>,
  ) {
    if (reports.length === 0) return;
    const watcher = yield* readShell(watcherThreadId);
    if (watcher === null || watcher.archivedAt !== null) {
      return yield* dropThread(watcherThreadId);
    }
    const id = NodeCrypto.randomUUID();
    const { text, notification } = threadWatchMessage(reports);
    yield* threads
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:thread-watch:${watcherThreadId}:${id}`),
        threadId: watcherThreadId,
        messageId: MessageId.make(`message:thread-watch:${id}`),
        text,
        notification,
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      })
      .pipe(Effect.catchCause(logFailure("thread watch wake failed", { watcherThreadId })));
  });

  const flushWhenDue = Effect.fn("ExowattThreadWatch.flushWhenDue")(function* (
    watcherThreadId: ThreadId,
  ) {
    while (true) {
      const batch = batches.get(watcherThreadId);
      if (batch === undefined) return;
      const due = Math.min(
        batch.lastAt + THREAD_WATCH_BATCH_QUIET_MS,
        batch.firstAt + THREAD_WATCH_BATCH_MAX_MS,
      );
      const now = yield* Clock.currentTimeMillis;
      if (now >= due) {
        batches.delete(watcherThreadId);
        return yield* deliver(watcherThreadId, [...batch.reports.values()]);
      }
      yield* Effect.sleep(due - now);
    }
  });

  const report = Effect.fn("ExowattThreadWatch.report")(function* (
    watcherThreadId: ThreadId,
    next: ThreadWatchReport,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const batch = batches.get(watcherThreadId);
    batches.set(watcherThreadId, {
      firstAt: batch?.firstAt ?? now,
      lastAt: now,
      reports: new Map(batch?.reports ?? []).set(`${next.threadId} ${next.kind}`, next),
    });
    if (flushing.has(watcherThreadId)) return;
    flushing.add(watcherThreadId);
    yield* flushWhenDue(watcherThreadId).pipe(
      Effect.catchCause(logFailure("thread watch flush failed", { watcherThreadId })),
      Effect.ensuring(Effect.sync(() => flushing.delete(watcherThreadId))),
      Effect.forkIn(scope),
    );
  });

  const milestoneLine = Effect.fn("ExowattThreadWatch.milestoneLine")(function* (
    shell: OrchestrationV2ThreadShell,
    state: ThreadsThreadState,
  ) {
    const milestone = threadsMilestone(state);
    if (milestone === null) return null;
    const pending = yield* readThreadsPendingRequests(shell).pipe(
      Effect.provideService(ThreadManagement.ThreadManagementService, threads),
      Effect.orElseSucceed(() => []),
    );
    const summary = threadsListenSummary(milestone, threadsThreadStatus(shell, pending));
    const said =
      milestone === "finished" && shell.latestVisibleMessage?.role === "assistant"
        ? `: ${clip(shell.latestVisibleMessage.text, SNIPPET_LENGTH)}`
        : "";
    return {
      threadId: shell.id,
      kind: milestone,
      line: `${clip(`${summary}${said}`, LINE_LENGTH)} (thread ${shell.id})`,
    } satisfies ThreadWatchReport;
  });

  const evaluate = Effect.fn("ExowattThreadWatch.evaluate")(function* (threadId: ThreadId) {
    if (!isWatched(threadId)) return;
    const shell = yield* readShell(threadId);
    if (shell === null || shell.archivedAt !== null) return yield* dropThread(threadId);
    const state = threadsThreadState(shell);
    const signature = signatureOf(shell, state);
    const before = observed.get(threadId);
    const now = yield* Clock.currentTimeMillis;
    observed.set(threadId, {
      state,
      signature,
      lastActivityAt: now,
      stalledFor: new Set(),
    });
    if (signature === null || signature === before?.signature) return;
    const line = yield* milestoneLine(shell, state);
    if (line === null) return;
    yield* Effect.forEach(watchersOf(threadId), (row) => report(row.watcherThreadId, line), {
      discard: true,
    });
  });

  const checkStalls = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    for (const own of watches.values()) {
      for (const row of own.values()) {
        const seen = observed.get(row.watchedThreadId);
        if (
          row.stallMinutes === 0 ||
          seen === undefined ||
          seen.state !== "running" ||
          seen.stalledFor.has(row.watcherThreadId) ||
          now - seen.lastActivityAt < row.stallMinutes * 60_000
        ) {
          continue;
        }
        observed.set(row.watchedThreadId, {
          ...seen,
          stalledFor: new Set(seen.stalledFor).add(row.watcherThreadId),
        });
        const shell = yield* readShell(row.watchedThreadId);
        const quiet = Math.round((now - seen.lastActivityAt) / 60_000);
        yield* report(row.watcherThreadId, {
          threadId: row.watchedThreadId,
          kind: "stalled",
          line: `stalled: "${shell?.title ?? row.watchedThreadId}": still running, no activity for ${quiet} minutes (thread ${row.watchedThreadId})`,
        });
      }
    }
  });

  const worker = yield* makeDrainableWorker((threadId: ThreadId) => {
    dirty.delete(threadId);
    return evaluate(threadId).pipe(
      Effect.catchCause(logFailure("thread watch evaluation failed", { threadId })),
    );
  });

  const handle: ExowattThreadWatch["Service"]["handle"] = Effect.fn("ExowattThreadWatch.handle")(
    function* (event) {
      const threadId = event.threadId;
      if (threadId === undefined || threadId === null) return;
      if (event.type === "thread.deleted" || event.type === "thread.archived") {
        return yield* dropThread(threadId);
      }
      if (!isWatched(threadId) || dirty.has(threadId)) return;
      dirty.add(threadId);
      yield* worker.enqueue(threadId);
    },
  );

  /** A thread that went away while the server was down leaves its watches instead. */
  const restore = Effect.fn("ExowattThreadWatch.restore")(function* (threadId: ThreadId) {
    const shell = yield* readShell(threadId);
    if (shell === null || shell.archivedAt !== null) return yield* dropThread(threadId);
    if (isWatched(threadId)) yield* baseline(threadId);
  });

  const watch: ExowattThreadWatch["Service"]["watch"] = Effect.fn("ExowattThreadWatch.watch")(
    function* ({ watcherThreadId, threadIds, stallMinutes }) {
      const own = watches.get(watcherThreadId) ?? new Map<ThreadId, ThreadWatchRow>();
      const watchedAt = DateTime.formatIso(yield* DateTime.now);
      for (const threadId of new Set(threadIds)) {
        if (threadId === watcherThreadId) continue;
        const existing = own.get(threadId);
        const row: ThreadWatchRow = {
          watcherThreadId,
          watchedThreadId: threadId,
          stallMinutes:
            stallMinutes ?? existing?.stallMinutes ?? THREADS_WATCH_DEFAULT_STALL_MINUTES,
          watchedAt: existing?.watchedAt ?? watchedAt,
        };
        yield* store.upsert(row);
        own.set(threadId, row);
        watches.set(watcherThreadId, own);
        yield* baseline(threadId);
      }
      return rowsOf(watcherThreadId);
    },
  );

  const unwatch: ExowattThreadWatch["Service"]["unwatch"] = Effect.fn("ExowattThreadWatch.unwatch")(
    function* ({ watcherThreadId, threadIds }) {
      const own = watches.get(watcherThreadId);
      if (own === undefined) return [];
      const removed = threadIds === "all" ? [...own.keys()] : threadIds.filter((id) => own.has(id));
      yield* store.remove(watcherThreadId, removed);
      for (const threadId of removed) own.delete(threadId);
      if (own.size === 0) watches.delete(watcherThreadId);
      forgetReports((report) => removed.includes(report.threadId), watcherThreadId);
      return rowsOf(watcherThreadId);
    },
  );

  const list: ExowattThreadWatch["Service"]["list"] = (watcherThreadId) =>
    Effect.sync(() => rowsOf(watcherThreadId));

  const start: ExowattThreadWatch["Service"]["start"] = Effect.fn("ExowattThreadWatch.start")(
    function* () {
      yield* forkParked(
        Effect.gen(function* () {
          // Watches restored from the store start their stall clocks now.
          const restored = new Set([
            ...watches.keys(),
            ...[...watches.values()].flatMap((own) => [...own.keys()]),
          ]);
          yield* Effect.forEach(restored, restore, { discard: true });
          yield* Effect.forkScoped(
            Effect.forever(
              Effect.sleep(STALL_CHECK_MS).pipe(
                Effect.andThen(checkStalls),
                Effect.catchCause(logFailure("thread watch stall check failed", {})),
              ),
            ),
          );
          yield* Stream.runForEach(threads.streamDomainEvents, handle);
        }).pipe(Effect.scoped, Effect.catchCause(logFailure("thread watch reactor stopped", {}))),
      );
    },
  );

  return ExowattThreadWatch.of({ watch, unwatch, list, handle, drain: worker.drain, start });
});

export const layer = Layer.effect(
  ExowattThreadWatch,
  make.pipe(Effect.tap((service) => service.start())),
);
