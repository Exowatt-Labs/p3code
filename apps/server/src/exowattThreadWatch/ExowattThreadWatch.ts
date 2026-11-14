// exowatt: `thread_watch` — a coordinator thread watches other threads and is woken with ONE
// coalesced report when they reach a milestone (finished / needs-you / failed, the same notion
// `thread_listen` uses) or stall. Each wake re-sends the watcher's whole prompt, so reports are
// batched per watcher: flushed once the batch is quiet for BATCH_QUIET_MS or BATCH_MAX_MS old.
// Watches persist in `exowatt_thread_watches`; pending batches are in memory only. A wake whose
// dispatch fails is retried with backoff under the same command and message ids.
// @effect-diagnostics-next-line nodeBuiltinImport:off -- synchronous ids for wake commands and messages.
import * as NodeCrypto from "node:crypto";

import {
  CommandId,
  MessageId,
  type OrchestrationV2Notification,
  type OrchestrationV2ThreadShell,
  THREADS_WATCH_DEFAULT_STALL_MINUTES,
  type ProjectId,
  type RunId,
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
import * as Queue from "effect/Queue";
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
/** A wake that cannot be delivered is retried this many times, then dropped with a warning. */
const MAX_DELIVERY_ATTEMPTS = 10;
const RETRY_MAX_MS = 5 * 60_000;
const SNIPPET_LENGTH = 500;
const LINE_LENGTH = 700;

type ThreadWatchReportKind = "finished" | "needs-you" | "failed" | "stalled";

interface ThreadWatchReport {
  readonly threadId: ThreadId;
  readonly kind: ThreadWatchReportKind;
  /** Kind, title and what the watcher needs to act on; the thread id is appended on delivery. */
  readonly summary: string;
  /** A finished run whose final assistant reply is read once, when the batch is delivered. */
  readonly reply: { readonly projectId: ProjectId; readonly runId: RunId } | null;
}

/** A failed read is not a missing thread: only a confirmed missing one leaves its watches. */
type ShellRead =
  | { readonly _tag: "found"; readonly shell: OrchestrationV2ThreadShell }
  | { readonly _tag: "gone" }
  | { readonly _tag: "failed" };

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
  /** Set once a delivery failed: the wake's id is kept while its reports are unchanged. */
  readonly retry: Retry | null;
}

interface Retry {
  readonly id: string;
  readonly attempts: number;
  readonly at: number;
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
function threadWatchMessage(
  reports: ReadonlyArray<{ readonly kind: ThreadWatchReportKind; readonly line: string }>,
): {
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

  const readShell = (threadId: ThreadId): Effect.Effect<ShellRead> =>
    threads.getThreadShell(threadId).pipe(
      Effect.map((shell): ShellRead =>
        shell === null || shell.deletedAt !== null ? { _tag: "gone" } : { _tag: "found", shell },
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("thread watch shell read failed", { threadId, cause }).pipe(
              Effect.as<ShellRead>({ _tag: "failed" }),
            ),
      ),
    );

  const baseline = Effect.fn("ExowattThreadWatch.baseline")(function* (threadId: ThreadId) {
    if (observed.has(threadId)) return;
    const read = yield* readShell(threadId);
    if (read._tag !== "found") return;
    const shell = read.shell;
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

  /** The finished run's final assistant message, read through the thread records. */
  const replyOf = (next: ThreadWatchReport): Effect.Effect<string | null> =>
    next.reply === null
      ? Effect.succeed(null)
      : threads
          .getProjectThreadRecords(
            { projectId: next.reply.projectId, threadId: next.threadId },
            ["messages"],
            { messageRoles: ["assistant"], messageRunIds: [next.reply.runId] },
          )
          .pipe(
            Effect.map(
              ({ messages }) =>
                messages.findLast(
                  (message) => message.role === "assistant" && message.runId === next.reply?.runId,
                )?.text ?? null,
            ),
            Effect.orElseSucceed(() => null),
          );

  /** Reports for watches that still exist; an unwatch or archive may land mid-delivery. */
  const stillWatched = (watcherThreadId: ThreadId, reports: ReadonlyArray<ThreadWatchReport>) =>
    reports.filter((next) => watches.get(watcherThreadId)?.has(next.threadId) === true);

  /** Puts undelivered reports back with backoff; a report that arrived since wins over its older copy. */
  const retryLater = Effect.fn("ExowattThreadWatch.retryLater")(function* (
    watcherThreadId: ThreadId,
    reports: ReadonlyArray<ThreadWatchReport>,
    id: string,
    attempts: number,
  ) {
    const kept = stillWatched(watcherThreadId, reports);
    if (kept.length === 0) return;
    if (attempts >= MAX_DELIVERY_ATTEMPTS) {
      return yield* Effect.logWarning("thread watch wake dropped after repeated failures", {
        watcherThreadId,
        attempts,
        threadIds: kept.map((next) => next.threadId),
      });
    }
    const now = yield* Clock.currentTimeMillis;
    const batch = batches.get(watcherThreadId);
    const at = now + Math.min(THREAD_WATCH_BATCH_QUIET_MS * 2 ** (attempts - 1), RETRY_MAX_MS);
    batches.set(watcherThreadId, {
      firstAt: batch?.firstAt ?? now,
      lastAt: now,
      reports: new Map([
        ...kept.map((next) => [`${next.threadId} ${next.kind}`, next] as const),
        ...(batch?.reports ?? []),
      ]),
      // Reports that joined meanwhile change the wake, so it needs a new id.
      retry: { id: batch === undefined ? id : NodeCrypto.randomUUID(), attempts, at },
    });
  });

  const deliver = Effect.fn("ExowattThreadWatch.deliver")(function* (
    watcherThreadId: ThreadId,
    batch: Batch,
  ) {
    const reports = stillWatched(watcherThreadId, [...batch.reports.values()]);
    if (reports.length === 0) return;
    const id = batch.retry?.id ?? NodeCrypto.randomUUID();
    const attempts = (batch.retry?.attempts ?? 0) + 1;
    const watcher = yield* readShell(watcherThreadId);
    if (watcher._tag === "failed") return yield* retryLater(watcherThreadId, reports, id, attempts);
    if (watcher._tag === "gone" || watcher.shell.archivedAt !== null) {
      return yield* dropThread(watcherThreadId);
    }
    const lines = yield* Effect.forEach(reports, (next) =>
      replyOf(next).pipe(
        Effect.map((said) => ({
          report: next,
          kind: next.kind,
          line: `${clip(`${next.summary}${said === null ? "" : `: ${clip(said, SNIPPET_LENGTH)}`}`, LINE_LENGTH)} (thread ${next.threadId})`,
        })),
      ),
    );
    const current = new Set(stillWatched(watcherThreadId, reports));
    const kept = lines.filter((line) => current.has(line.report));
    if (kept.length === 0) return;
    const { text, notification } = threadWatchMessage(kept);
    const delivered = yield* threads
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
      .pipe(
        Effect.as(true),
        Effect.catchCause((cause) =>
          logFailure("thread watch wake failed", { watcherThreadId, attempts })(cause).pipe(
            Effect.as(false),
          ),
        ),
      );
    if (!delivered) {
      yield* retryLater(
        watcherThreadId,
        kept.map((line) => line.report),
        id,
        attempts,
      );
    }
  });

  const flushWhenDue = Effect.fn("ExowattThreadWatch.flushWhenDue")(function* (
    watcherThreadId: ThreadId,
  ) {
    while (true) {
      const batch = batches.get(watcherThreadId);
      if (batch === undefined) return;
      const due = Math.max(
        Math.min(
          batch.lastAt + THREAD_WATCH_BATCH_QUIET_MS,
          batch.firstAt + THREAD_WATCH_BATCH_MAX_MS,
        ),
        batch.retry?.at ?? 0,
      );
      const now = yield* Clock.currentTimeMillis;
      if (now >= due) {
        batches.delete(watcherThreadId);
        // Reports that arrive while this delivers start no flusher of their own, so loop for them.
        yield* deliver(watcherThreadId, batch);
        continue;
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
      // A changed wake keeps its backoff but gets a new id.
      retry: batch?.retry == null ? null : { ...batch.retry, id: NodeCrypto.randomUUID() },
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
    return {
      threadId: shell.id,
      kind: milestone,
      summary: threadsListenSummary(milestone, threadsThreadStatus(shell, pending)),
      reply:
        milestone === "finished" && shell.latestRunId !== null
          ? { projectId: shell.projectId, runId: shell.latestRunId }
          : null,
    } satisfies ThreadWatchReport;
  });

  const evaluate = Effect.fn("ExowattThreadWatch.evaluate")(function* (threadId: ThreadId) {
    if (!isWatched(threadId)) return;
    const read = yield* readShell(threadId);
    // The next event for this thread re-reads it.
    if (read._tag === "failed") return;
    if (read._tag === "gone" || read.shell.archivedAt !== null) return yield* dropThread(threadId);
    const shell = read.shell;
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
        const read = yield* readShell(row.watchedThreadId);
        const quiet = Math.round((now - seen.lastActivityAt) / 60_000);
        yield* report(row.watcherThreadId, {
          threadId: row.watchedThreadId,
          kind: "stalled",
          summary: `stalled: "${read._tag === "found" ? read.shell.title : row.watchedThreadId}": still running, no activity for ${quiet} minutes`,
          reply: null,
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
    const read = yield* readShell(threadId);
    if (read._tag === "failed") return;
    if (read._tag === "gone" || read.shell.archivedAt !== null) return yield* dropThread(threadId);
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
      // An unwatched thread's events are ignored, so a later watch must start from a fresh read.
      for (const threadId of removed) if (!isWatched(threadId)) observed.delete(threadId);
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
          // `streamDomainEvents` starts at the latest event when subscribed, so subscribe before
          // restoring and hold events until every baseline is read.
          const pending = yield* Queue.unbounded<WatchEvent>();
          yield* Effect.forkScoped(
            Stream.runForEach(threads.streamDomainEvents, (event) =>
              Queue.offer(pending, event),
            ).pipe(Effect.catchCause(logFailure("thread watch event stream stopped", {}))),
            { startImmediately: true },
          );
          // Watches restored from the store start their stall clocks now.
          const restored = new Set([
            ...watches.keys(),
            ...[...watches.values()].flatMap((own) => [...own.keys()]),
          ]);
          yield* Effect.forEach(restored, restore, { discard: true });
          // One re-read catches a change between a baseline and the subscription taking hold.
          for (const threadId of restored) yield* handle({ type: "thread.restored", threadId });
          yield* Effect.forkScoped(
            Effect.forever(
              Effect.sleep(STALL_CHECK_MS).pipe(
                Effect.andThen(checkStalls),
                Effect.catchCause(logFailure("thread watch stall check failed", {})),
              ),
            ),
          );
          yield* Stream.runForEach(Stream.fromQueue(pending), handle);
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
