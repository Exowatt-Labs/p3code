// exowatt: `thread_watch` — a coordinator thread watches other threads and is woken with ONE
// coalesced report when they reach a milestone (finished / needs-you / failed, the same notion
// `thread_listen` uses) or stall. Each wake re-sends the watcher's whole prompt, so reports are
// batched per watcher: flushed once the batch is quiet for BATCH_QUIET_MS or BATCH_MAX_MS old.
// Watches persist in `exowatt_thread_watches`; pending batches are in memory only. Every state
// change (watch, unwatch, archive, evaluation, stall check, batch take and retry) runs under one
// lock, so none interleaves with another across an await; reply reads and the wake's dispatch run
// outside it and are re-validated or recorded under it. A wake whose dispatch outcome is unknown
// may have committed, so it is retried alone under its own ids until accepted or rejected; newer
// reports wait in a separate batch with ids of their own.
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
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import {
  readThreadsPendingRequests,
  threadsListenSummary,
  threadsMilestone,
  threadsThreadState,
  threadsThreadStatus,
} from "../mcp/toolkits/threads/threadState.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { dispatchWasNotAccepted } from "../orchestration-v2/ThreadMessageIntake.ts";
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
/** A wake that cannot be delivered, or a shell that cannot be read, is retried this many times. */
const MAX_ATTEMPTS = 10;
const RETRY_MAX_MS = 5 * 60_000;
/** Loading the stored watches and the domain-event tail are retried without limit. */
const STORE_RETRY_MS = 5_000;
const TAIL_RETRY_MS = 1_000;
/** How long a tool call waits for the stored watches before saying they are not loaded. */
const LOAD_WAIT_MS = 10_000;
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

/** A report for one registration; an unwatch and re-watch is a new registration. */
interface QueuedReport extends ThreadWatchReport {
  readonly registration: number;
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
  readonly reports: ReadonlyMap<string, QueuedReport>;
  /** Set once a delivery failed before any command could commit; the next try gets fresh ids. */
  readonly retry: { readonly attempts: number; readonly at: number } | null;
}

interface Wake {
  readonly reports: ReadonlyArray<QueuedReport>;
  readonly id: string;
  readonly attempts: number;
  readonly text: string;
  readonly notification: OrchestrationV2Notification;
}

const backoffMs = (attempts: number, baseMs = THREAD_WATCH_BATCH_QUIET_MS) =>
  Math.min(baseMs * 2 ** (attempts - 1), RETRY_MAX_MS);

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

/** A watch the reactor refuses: it would close a cycle, or its target is archived or deleted. */
export class ExowattThreadWatchRefusedError extends Schema.TaggedError<ExowattThreadWatchRefusedError>()(
  "ExowattThreadWatchRefusedError",
  { threadId: ThreadId, detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

/** The stored watches have not loaded yet (storage is failing); the call can be retried. */
export class ExowattThreadWatchUnavailableError extends Schema.TaggedError<ExowattThreadWatchUnavailableError>()(
  "ExowattThreadWatchUnavailableError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

export class ExowattThreadWatch extends Context.Service<
  ExowattThreadWatch,
  {
    /** Watch (or re-watch with new options) these threads; returns the watcher's watches. */
    readonly watch: (input: {
      readonly watcherThreadId: ThreadId;
      readonly threadIds: ReadonlyArray<ThreadId>;
      readonly stallMinutes: number | undefined;
    }) => Effect.Effect<
      ReadonlyArray<ThreadWatchRow>,
      | ExowattThreadWatchStoreError
      | ExowattThreadWatchRefusedError
      | ExowattThreadWatchUnavailableError
    >;
    readonly unwatch: (input: {
      readonly watcherThreadId: ThreadId;
      readonly threadIds: ReadonlyArray<ThreadId> | "all";
    }) => Effect.Effect<
      ReadonlyArray<ThreadWatchRow>,
      ExowattThreadWatchStoreError | ExowattThreadWatchUnavailableError
    >;
    readonly list: (
      watcherThreadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<ThreadWatchRow>, ExowattThreadWatchUnavailableError>;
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

const CYCLE_DETAIL =
  "that thread already watches this one, directly or through threads it watches; the watches would wake each other in a loop";

export const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const store = yield* ExowattThreadWatchStore;

  const watches = new Map<ThreadId, Map<ThreadId, ThreadWatchRow>>();
  /** Registration number per `watcher watched`; a report only reaches the registration it was made for. */
  const registrations = new Map<string, number>();
  let nextRegistration = 0;
  const observed = new Map<ThreadId, Observed>();
  const batches = new Map<ThreadId, Batch>();
  /** Per watcher, the wake whose dispatch may have committed; retried under its ids, never merged. */
  const unresolved = new Map<ThreadId, { readonly wake: Wake; readonly at: number }>();
  const flushing = new Set<ThreadId>();
  /** Threads queued for one re-read; a streaming run's burst of events costs one. */
  const dirty = new Set<ThreadId>();
  /** Consecutive failed reads per thread, and threads with a timed re-read pending. */
  const readFailures = new Map<ThreadId, number>();
  const readRetryPending = new Set<ThreadId>();
  const scope = yield* Scope.Scope;
  // The one critical section: state is only read and changed inside it, so a state transition
  // cannot interleave with another across an await. Never re-entered: helpers below assume it is held.
  const lock = yield* Semaphore.make(1);
  const serialized = lock.withPermits(1);

  const keyOf = (watcherThreadId: ThreadId, threadId: ThreadId) => `${watcherThreadId} ${threadId}`;
  const register = (row: ThreadWatchRow) => {
    const own = watches.get(row.watcherThreadId) ?? new Map<ThreadId, ThreadWatchRow>();
    const key = keyOf(row.watcherThreadId, row.watchedThreadId);
    if (!own.has(row.watchedThreadId) || !registrations.has(key)) {
      nextRegistration += 1;
      registrations.set(key, nextRegistration);
    }
    own.set(row.watchedThreadId, row);
    watches.set(row.watcherThreadId, own);
  };
  const deregister = (watcherThreadId: ThreadId, threadId: ThreadId) => {
    const own = watches.get(watcherThreadId);
    own?.delete(threadId);
    if (own?.size === 0) watches.delete(watcherThreadId);
    registrations.delete(keyOf(watcherThreadId, threadId));
  };

  // An empty registry is not a failed read: evaluation and the tools wait until the rows load.
  const loaded = yield* Deferred.make<void>();
  const load = Effect.fn("ExowattThreadWatch.load")(function* () {
    for (let attempts = 1; ; attempts += 1) {
      const rows = yield* Effect.exit(store.list());
      if (rows._tag === "Success") {
        yield* serialized(Effect.sync(() => rows.value.forEach(register)));
        return yield* Deferred.succeed(loaded, undefined);
      }
      if (Cause.hasInterruptsOnly(rows.cause)) return yield* Effect.interrupt;
      yield* Effect.logWarning("thread watch could not load stored watches; retrying", {
        attempts,
        cause: rows.cause,
      });
      yield* Effect.sleep(backoffMs(attempts, STORE_RETRY_MS));
    }
  });
  yield* load().pipe(
    Effect.catchCause(logFailure("thread watch load stopped", {})),
    Effect.forkIn(scope, { startImmediately: true }),
  );
  const awaitLoaded = Effect.gen(function* () {
    const ready = yield* Deferred.await(loaded).pipe(Effect.timeoutOption(LOAD_WAIT_MS));
    if (Option.isNone(ready)) {
      return yield* new ExowattThreadWatchUnavailableError({
        detail: "thread watches could not be loaded from storage yet; try again in a minute",
      });
    }
  });

  const rowsOf = (watcherThreadId: ThreadId): ReadonlyArray<ThreadWatchRow> => [
    ...(watches.get(watcherThreadId)?.values() ?? []),
  ];
  const watchersOf = (threadId: ThreadId) =>
    [...watches.values()].flatMap((own) => {
      const row = own.get(threadId);
      return row === undefined || row.watcherThreadId === threadId ? [] : [row];
    });
  const isWatched = (threadId: ThreadId) => [...watches.values()].some((own) => own.has(threadId));
  /** Whether following `from`'s watches, transitively, reaches `target`. */
  const reaches = (from: ThreadId, target: ThreadId) => {
    const seen = new Set<ThreadId>([from]);
    const queue = [from];
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      for (const watched of watches.get(next)?.keys() ?? []) {
        if (watched === target) return true;
        if (seen.has(watched)) continue;
        seen.add(watched);
        queue.push(watched);
      }
    }
    return false;
  };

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
  const isLeaving = (read: ShellRead) =>
    read._tag === "gone" || (read._tag === "found" && read.shell.archivedAt !== null);

  const observe = Effect.fn("ExowattThreadWatch.observe")(function* (
    shell: OrchestrationV2ThreadShell,
  ) {
    const state = threadsThreadState(shell);
    observed.set(shell.id, {
      state,
      signature: signatureOf(shell, state),
      lastActivityAt: yield* Clock.currentTimeMillis,
      stalledFor: new Set(),
    });
  });

  const forgetReports = (drop: (report: QueuedReport) => boolean, watcherThreadId?: ThreadId) => {
    for (const [watcher, batch] of batches) {
      if (watcherThreadId !== undefined && watcher !== watcherThreadId) continue;
      const kept = new Map([...batch.reports].filter(([, report]) => !drop(report)));
      if (kept.size === 0) batches.delete(watcher);
      else batches.set(watcher, { ...batch, reports: kept });
    }
  };

  const forgetUnwatched = (threadIds: Iterable<ThreadId>) => {
    for (const threadId of threadIds) {
      if (isWatched(threadId)) continue;
      // An unwatched thread's events are ignored, so a later watch must start from a fresh read.
      observed.delete(threadId);
      readFailures.delete(threadId);
    }
  };

  /** A deleted or archived thread leaves every watch it is on, as watcher or watched. */
  const dropThread = Effect.fn("ExowattThreadWatch.dropThread")(function* (threadId: ThreadId) {
    const had = watches.has(threadId) || isWatched(threadId);
    const watched = [...(watches.get(threadId)?.keys() ?? [])];
    for (const other of watched) deregister(threadId, other);
    for (const row of watchersOf(threadId)) deregister(row.watcherThreadId, threadId);
    observed.delete(threadId);
    readFailures.delete(threadId);
    batches.delete(threadId);
    unresolved.delete(threadId);
    forgetReports((report) => report.threadId === threadId);
    forgetUnwatched(watched);
    if (had) yield* store.removeThread(threadId).pipe(Effect.ignore);
  });

  /** Re-read a watched thread once; events arriving meanwhile join the same read. */
  const enqueue = (threadId: ThreadId): Effect.Effect<void> =>
    Effect.suspend(() => {
      if (!isWatched(threadId) || dirty.has(threadId)) return Effect.void;
      dirty.add(threadId);
      return worker.enqueue(threadId);
    });

  /** A read that failed is retried on a timer: the thread may emit no further event. */
  const retryRead = Effect.fn("ExowattThreadWatch.retryRead")(function* (threadId: ThreadId) {
    if (readRetryPending.has(threadId)) return;
    const attempts = (readFailures.get(threadId) ?? 0) + 1;
    readFailures.set(threadId, attempts);
    if (attempts > MAX_ATTEMPTS) {
      return yield* Effect.logWarning("thread watch stopped retrying a failed shell read", {
        threadId,
        attempts: MAX_ATTEMPTS,
      });
    }
    readRetryPending.add(threadId);
    yield* Effect.sleep(backoffMs(attempts)).pipe(
      Effect.andThen(Effect.sync(() => readRetryPending.delete(threadId))),
      Effect.andThen(enqueue(threadId)),
      Effect.onInterrupt(() => Effect.sync(() => readRetryPending.delete(threadId))),
      Effect.forkIn(scope),
    );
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

  /** Reports whose registration still stands; an unwatch or archive may land mid-delivery. */
  const stillWatched = <R extends QueuedReport>(
    watcherThreadId: ThreadId,
    reports: ReadonlyArray<R>,
  ) =>
    reports.filter(
      (next) => registrations.get(keyOf(watcherThreadId, next.threadId)) === next.registration,
    );

  /**
   * Puts reports no command committed back with backoff; a report that arrived since wins over its
   * older copy, and the next try gets fresh ids.
   */
  const retryLater = Effect.fn("ExowattThreadWatch.retryLater")(function* (
    watcherThreadId: ThreadId,
    reports: ReadonlyArray<QueuedReport>,
    attempts: number,
  ) {
    const kept = stillWatched(watcherThreadId, reports);
    if (kept.length === 0) return;
    if (attempts >= MAX_ATTEMPTS) {
      return yield* Effect.logWarning("thread watch wake dropped after repeated failures", {
        watcherThreadId,
        attempts,
        threadIds: kept.map((next) => next.threadId),
      });
    }
    const now = yield* Clock.currentTimeMillis;
    const batch = batches.get(watcherThreadId);
    batches.set(watcherThreadId, {
      firstAt: batch?.firstAt ?? now,
      lastAt: now,
      reports: new Map([
        ...kept.map((next) => [`${next.threadId} ${next.kind}`, next] as const),
        ...(batch?.reports ?? []),
      ]),
      retry: { attempts, at: now + backoffMs(attempts) },
    });
  });

  /** A wake that may have committed is retried as it was, under its ids, until resolved. */
  const retryUnresolved = Effect.fn("ExowattThreadWatch.retryUnresolved")(function* (
    watcherThreadId: ThreadId,
    wake: Wake,
  ) {
    if (stillWatched(watcherThreadId, wake.reports).length === 0) return;
    if (wake.attempts >= MAX_ATTEMPTS) {
      return yield* Effect.logWarning("thread watch wake dropped after repeated failures", {
        watcherThreadId,
        attempts: wake.attempts,
        threadIds: wake.reports.map((next) => next.threadId),
      });
    }
    const now = yield* Clock.currentTimeMillis;
    unresolved.set(watcherThreadId, { wake, at: now + backoffMs(wake.attempts) });
  });

  type Line = {
    readonly report: QueuedReport;
    readonly kind: ThreadWatchReportKind;
    readonly line: string;
  };

  /** Locked: takes the watcher's batch once it is due, or says how long to wait. */
  const takeDue = (watcherThreadId: ThreadId) =>
    serialized(
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        // An unresolved wake goes first, and alone; newer reports wait until it is resolved.
        const pendingWake = unresolved.get(watcherThreadId);
        if (pendingWake !== undefined) {
          if (now < pendingWake.at) return { _tag: "wait", ms: pendingWake.at - now } as const;
          unresolved.delete(watcherThreadId);
          return { _tag: "redeliver", wake: pendingWake.wake } as const;
        }
        const batch = batches.get(watcherThreadId);
        if (batch === undefined) {
          // Cleared in the same critical section as the empty check, so no report is stranded.
          flushing.delete(watcherThreadId);
          return { _tag: "done" } as const;
        }
        const due = Math.max(
          Math.min(
            batch.lastAt + THREAD_WATCH_BATCH_QUIET_MS,
            batch.firstAt + THREAD_WATCH_BATCH_MAX_MS,
          ),
          batch.retry?.at ?? 0,
        );
        if (now < due) return { _tag: "wait", ms: due - now } as const;
        batches.delete(watcherThreadId);
        return {
          _tag: "deliver",
          batch,
          reports: stillWatched(watcherThreadId, [...batch.reports.values()]),
        } as const;
      }),
    );

  /** Locked: re-validates the batch after the reply reads and returns the wake to dispatch. */
  const prepareWake = Effect.fn("ExowattThreadWatch.prepareWake")(function* (
    watcherThreadId: ThreadId,
    batch: Batch,
    lines: ReadonlyArray<Line>,
  ) {
    const current = new Set(
      stillWatched(
        watcherThreadId,
        lines.map((line) => line.report),
      ),
    );
    const kept = lines.filter((line) => current.has(line.report));
    if (kept.length === 0) return null;
    const reports = kept.map((line) => line.report);
    const attempts = (batch.retry?.attempts ?? 0) + 1;
    const watcher = yield* readShell(watcherThreadId);
    if (watcher._tag === "failed") {
      yield* retryLater(watcherThreadId, reports, attempts);
      return null;
    }
    if (isLeaving(watcher)) {
      yield* dropThread(watcherThreadId);
      return null;
    }
    return {
      reports,
      id: NodeCrypto.randomUUID(),
      attempts,
      ...threadWatchMessage(kept),
    } satisfies Wake;
  });

  /** Locked: re-validates an unresolved wake; it is re-sent unchanged so a replay matches it. */
  const prepareRedeliver = Effect.fn("ExowattThreadWatch.prepareRedeliver")(function* (
    watcherThreadId: ThreadId,
    wake: Wake,
  ) {
    if (stillWatched(watcherThreadId, wake.reports).length === 0) return null;
    const next = { ...wake, attempts: wake.attempts + 1 } satisfies Wake;
    const watcher = yield* readShell(watcherThreadId);
    if (watcher._tag === "failed") {
      yield* retryUnresolved(watcherThreadId, next);
      return null;
    }
    if (isLeaving(watcher)) {
      yield* dropThread(watcherThreadId);
      return null;
    }
    return next;
  });

  /** Unlocked, so a slow commit holds up no evaluation; its outcome is recorded under the lock. */
  const dispatchWake = Effect.fn("ExowattThreadWatch.dispatchWake")(function* (
    watcherThreadId: ThreadId,
    wake: Wake,
  ) {
    const { id, attempts } = wake;
    const outcome = yield* threads
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:thread-watch:${watcherThreadId}:${id}`),
        threadId: watcherThreadId,
        messageId: MessageId.make(`message:thread-watch:${id}`),
        text: wake.text,
        notification: wake.notification,
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      })
      .pipe(
        Effect.as("delivered" as const),
        Effect.catchCause((cause) => {
          const error = Cause.findErrorOption(cause);
          // A rejected command id stays rejected on replay; an unknown outcome may have committed.
          const rejected = Option.isSome(error) && dispatchWasNotAccepted(error.value);
          return logFailure("thread watch wake failed", { watcherThreadId, attempts, rejected })(
            cause,
          ).pipe(Effect.as(rejected ? ("rejected" as const) : ("unknown" as const)));
        }),
      );
    if (outcome === "delivered") return;
    // Rejected: nothing committed, so its reports rejoin the batch. Unknown: kept apart, same ids.
    yield* serialized(
      outcome === "rejected"
        ? retryLater(watcherThreadId, wake.reports, attempts)
        : retryUnresolved(watcherThreadId, wake),
    );
  });

  const flushWhenDue = Effect.fn("ExowattThreadWatch.flushWhenDue")(function* (
    watcherThreadId: ThreadId,
  ) {
    while (true) {
      const step = yield* takeDue(watcherThreadId);
      if (step._tag === "done") return;
      if (step._tag === "wait") {
        yield* Effect.sleep(step.ms);
        continue;
      }
      if (step._tag === "redeliver") {
        const again = yield* serialized(prepareRedeliver(watcherThreadId, step.wake));
        if (again !== null) yield* dispatchWake(watcherThreadId, again);
        continue;
      }
      if (step.reports.length === 0) continue;
      // Reply reads are the only I/O outside the lock; the dispatch re-validates after them.
      const lines = yield* Effect.forEach(step.reports, (next) =>
        replyOf(next).pipe(
          Effect.map((said): Line => ({
            report: next,
            kind: next.kind,
            line: `${clip(`${next.summary}${said === null ? "" : `: ${clip(said, SNIPPET_LENGTH)}`}`, LINE_LENGTH)} (thread ${next.threadId})`,
          })),
        ),
      );
      const wake = yield* serialized(prepareWake(watcherThreadId, step.batch, lines));
      // Reports that arrive meanwhile start no flusher of their own, so the loop takes them next.
      if (wake !== null) yield* dispatchWake(watcherThreadId, wake);
    }
  });

  /** Locked: adds a report to the watcher's batch, starting its flusher if none runs. */
  const report = Effect.fn("ExowattThreadWatch.report")(function* (
    watcherThreadId: ThreadId,
    line: ThreadWatchReport,
  ) {
    const registration = registrations.get(keyOf(watcherThreadId, line.threadId));
    if (registration === undefined) return;
    const next: QueuedReport = { ...line, registration };
    const now = yield* Clock.currentTimeMillis;
    const batch = batches.get(watcherThreadId);
    const reports = new Map(batch?.reports ?? []);
    // A milestone supersedes a stall report for the same thread still waiting in the batch.
    if (next.kind !== "stalled") reports.delete(`${next.threadId} stalled`);
    reports.set(`${next.threadId} ${next.kind}`, next);
    batches.set(watcherThreadId, {
      firstAt: batch?.firstAt ?? now,
      lastAt: now,
      reports,
      retry: batch?.retry ?? null,
    });
    if (flushing.has(watcherThreadId)) return;
    flushing.add(watcherThreadId);
    yield* flushWhenDue(watcherThreadId).pipe(
      // A normal exit clears the flag inside `takeDue`; clearing it again could orphan a successor.
      Effect.onError(() =>
        serialized(
          Effect.sync(() => {
            flushing.delete(watcherThreadId);
          }),
        ),
      ),
      Effect.catchCause(logFailure("thread watch flush failed", { watcherThreadId })),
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

  /** Locked. */
  const evaluate = Effect.fn("ExowattThreadWatch.evaluate")(function* (threadId: ThreadId) {
    if (!isWatched(threadId)) return;
    const read = yield* readShell(threadId);
    if (read._tag === "failed") return yield* retryRead(threadId);
    readFailures.delete(threadId);
    if (isLeaving(read)) return yield* dropThread(threadId);
    if (read._tag !== "found") return;
    const shell = read.shell;
    const state = threadsThreadState(shell);
    const signature = signatureOf(shell, state);
    const before = observed.get(threadId);
    yield* observe(shell);
    if (signature === null || signature === before?.signature) return;
    const line = yield* milestoneLine(shell, state);
    if (line === null) return;
    yield* Effect.forEach(watchersOf(threadId), (row) => report(row.watcherThreadId, line), {
      discard: true,
    });
  });

  const stallDue = (row: ThreadWatchRow, now: number) => {
    const seen = observed.get(row.watchedThreadId);
    return row.stallMinutes !== 0 &&
      seen !== undefined &&
      seen.state === "running" &&
      !seen.stalledFor.has(row.watcherThreadId) &&
      now - seen.lastActivityAt >= row.stallMinutes * 60_000
      ? seen
      : null;
  };

  /** Locked. */
  const checkStalls = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const rows = [...watches.values()].flatMap((own) => [...own.values()]);
    for (const row of rows) {
      if (watches.get(row.watcherThreadId)?.get(row.watchedThreadId) !== row) continue;
      if (stallDue(row, now) === null) continue;
      const read = yield* readShell(row.watchedThreadId);
      if (read._tag === "failed") continue;
      if (isLeaving(read)) {
        yield* dropThread(row.watchedThreadId);
        continue;
      }
      if (read._tag !== "found") continue;
      // The thread moved on before its event was evaluated: that evaluation reports it, not a stall.
      if (threadsThreadState(read.shell) !== "running") {
        yield* enqueue(row.watchedThreadId);
        continue;
      }
      const seen = stallDue(row, now);
      if (seen === null) continue;
      observed.set(row.watchedThreadId, {
        ...seen,
        stalledFor: new Set(seen.stalledFor).add(row.watcherThreadId),
      });
      const quiet = Math.round((now - seen.lastActivityAt) / 60_000);
      yield* report(row.watcherThreadId, {
        threadId: row.watchedThreadId,
        kind: "stalled",
        summary: `stalled: "${read.shell.title}": still running, no activity for ${quiet} minutes`,
        reply: null,
      });
    }
  });

  const worker = yield* makeDrainableWorker((threadId: ThreadId) => {
    dirty.delete(threadId);
    return serialized(evaluate(threadId)).pipe(
      Effect.catchCause(logFailure("thread watch evaluation failed", { threadId })),
    );
  });

  const handle: ExowattThreadWatch["Service"]["handle"] = Effect.fn("ExowattThreadWatch.handle")(
    function* (event) {
      const threadId = event.threadId;
      if (threadId === undefined || threadId === null) return;
      if (event.type === "thread.deleted" || event.type === "thread.archived") {
        return yield* serialized(dropThread(threadId));
      }
      yield* enqueue(threadId);
    },
  );

  /** A thread that went away while the server was down leaves its watches instead. */
  const restore = Effect.fn("ExowattThreadWatch.restore")(function* (threadId: ThreadId) {
    const read = yield* readShell(threadId);
    if (read._tag === "failed") return;
    if (isLeaving(read)) return yield* dropThread(threadId);
    if (read._tag === "found" && isWatched(threadId) && !observed.has(threadId)) {
      yield* observe(read.shell);
    }
  });

  const watchLocked = Effect.fn("ExowattThreadWatch.watch")(function* ({
    watcherThreadId,
    threadIds,
    stallMinutes,
  }: Parameters<ExowattThreadWatch["Service"]["watch"]>[0]) {
    const targets = [...new Set(threadIds)].filter((threadId) => threadId !== watcherThreadId);
    // Checked here, not only by the tool: two concurrent watches could otherwise close a cycle.
    for (const threadId of targets) {
      if (reaches(threadId, watcherThreadId)) {
        return yield* new ExowattThreadWatchRefusedError({ threadId, detail: CYCLE_DETAIL });
      }
    }
    const watchedAt = DateTime.formatIso(yield* DateTime.now);
    for (const threadId of targets) {
      const existing = watches.get(watcherThreadId)?.get(threadId);
      const row: ThreadWatchRow = {
        watcherThreadId,
        watchedThreadId: threadId,
        stallMinutes: stallMinutes ?? existing?.stallMinutes ?? THREADS_WATCH_DEFAULT_STALL_MINUTES,
        watchedAt: existing?.watchedAt ?? watchedAt,
      };
      // The row and the registry change together; a cancel between them would split them.
      yield* Effect.uninterruptible(
        store.upsert(row).pipe(Effect.tap(() => Effect.sync(() => register(row)))),
      );
      // The target may have been archived after the tool checked it; such a watch never stands.
      const read = yield* readShell(threadId);
      if (isLeaving(read)) {
        yield* dropThread(threadId);
        return yield* new ExowattThreadWatchRefusedError({
          threadId,
          detail: read._tag === "gone" ? "the thread was deleted" : "the thread is archived",
        });
      }
      if (read._tag === "found" && !observed.has(threadId)) yield* observe(read.shell);
      // No baseline yet: retry on a timer, a hung target may emit no further event.
      if (read._tag === "failed") yield* retryRead(threadId);
    }
    return rowsOf(watcherThreadId);
  });
  const watch: ExowattThreadWatch["Service"]["watch"] = (input) =>
    awaitLoaded.pipe(Effect.andThen(serialized(watchLocked(input))));

  const unwatchLocked = Effect.fn("ExowattThreadWatch.unwatch")(function* ({
    watcherThreadId,
    threadIds,
  }: Parameters<ExowattThreadWatch["Service"]["unwatch"]>[0]) {
    const own = watches.get(watcherThreadId);
    if (own === undefined) return [];
    const removed = threadIds === "all" ? [...own.keys()] : threadIds.filter((id) => own.has(id));
    yield* Effect.uninterruptible(
      store.remove(watcherThreadId, removed).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            for (const threadId of removed) deregister(watcherThreadId, threadId);
          }),
        ),
      ),
    );
    forgetUnwatched(removed);
    forgetReports((report) => removed.includes(report.threadId), watcherThreadId);
    return rowsOf(watcherThreadId);
  });
  const unwatch: ExowattThreadWatch["Service"]["unwatch"] = (input) =>
    awaitLoaded.pipe(Effect.andThen(serialized(unwatchLocked(input))));

  const list: ExowattThreadWatch["Service"]["list"] = (watcherThreadId) =>
    awaitLoaded.pipe(Effect.map(() => rowsOf(watcherThreadId)));

  const start: ExowattThreadWatch["Service"]["start"] = Effect.fn("ExowattThreadWatch.start")(
    function* () {
      yield* forkParked(
        Effect.gen(function* () {
          yield* Deferred.await(loaded);
          // `streamDomainEvents` starts at the latest event when subscribed, so subscribe before
          // restoring and hold events until every baseline is read.
          const pending = yield* Queue.unbounded<WatchEvent>();
          const watchedIds = () => [...watches.values()].flatMap((own) => [...own.keys()]);
          // The live tail has no replay cursor: after a reconnect every watched thread is re-read
          // once, behind the new subscription, so a milestone reached during the outage is reported.
          const tail = Effect.fn("ExowattThreadWatch.tail")(function* () {
            let failures = 0;
            while (true) {
              let received = false;
              const subscription = yield* Stream.runForEach(threads.streamDomainEvents, (event) =>
                Effect.sync(() => {
                  received = true;
                }).pipe(Effect.andThen(Queue.offer(pending, event))),
              ).pipe(Effect.forkChild({ startImmediately: true }));
              if (failures > 0) {
                const rereads = yield* serialized(Effect.sync(watchedIds));
                // A watcher archived during the outage only shows up on its own shell.
                const watchers = yield* serialized(Effect.sync(() => [...watches.keys()]));
                for (const threadId of watchers) yield* serialized(restore(threadId));
                for (const threadId of new Set(rereads)) {
                  yield* Queue.offer(pending, { type: "thread.restored", threadId });
                }
              }
              const exit = yield* Fiber.await(subscription);
              if (exit._tag === "Failure" && Cause.hasInterruptsOnly(exit.cause)) {
                return yield* Effect.interrupt;
              }
              failures = received ? 1 : failures + 1;
              yield* Effect.logWarning("thread watch event stream stopped; reconnecting", {
                failures,
                ...(exit._tag === "Failure" ? { cause: exit.cause } : {}),
              });
              yield* Effect.sleep(backoffMs(failures, TAIL_RETRY_MS));
            }
          });
          yield* Effect.forkScoped(tail(), { startImmediately: true });
          // Watches restored from the store start their stall clocks now.
          const restored = new Set([...watches.keys(), ...watchedIds()]);
          yield* Effect.forEach(restored, (threadId) => serialized(restore(threadId)), {
            discard: true,
          });
          // One re-read catches a change between a baseline and the subscription taking hold.
          for (const threadId of restored) yield* handle({ type: "thread.restored", threadId });
          yield* Effect.forkScoped(
            Effect.forever(
              Effect.sleep(STALL_CHECK_MS).pipe(
                Effect.andThen(serialized(checkStalls)),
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
