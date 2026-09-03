/**
 * Exowatt: quiet server-side thread supervisor.
 *
 * Once a minute, look at every thread under supervision that is not on hold
 * and ask ThreadSupervisionPolicy whether anything is wrong. When it is, do
 * exactly one thing and record it against the thread's supervision counters:
 *
 * - resume:  an idle thread with an unfinished plan gets a fixed nudge turn.
 * - restart: a crashed thread gets a fixed nudge turn (a new turn reopens the
 *            provider session through the normal turn-start path).
 * - hold:    the policy limits are exhausted; stop intervening and surface an
 *            error-toned activity on the supervised thread and, when there is
 *            one, on the supervisor (Command Center) thread.
 *
 * Nothing is emitted when nothing is wrong. Running server-side means the
 * backstop survives client restarts and costs no tokens while it waits.
 *
 * Every decision is dispatched with the snapshot sequence it was made from;
 * the engine rejects it if the thread moved in between (see thread.auto-settle).
 *
 * @module ThreadSupervisionReactor
 */
import {
  CommandId,
  EventId,
  MessageId,
  type OrchestrationThreadShell,
  type ThreadId,
  type ThreadSupervision,
} from "@t3tools/contracts";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";

import { forkParked } from "../serverActivation.ts";
import * as OrchestrationEngine from "./Services/OrchestrationEngine.ts";
import * as ProjectionSnapshotQuery from "./Services/ProjectionSnapshotQuery.ts";
import {
  currentPlanStep,
  decideSupervisionAction,
  isSupervisionCandidate,
  latestPlanFromActivities,
  observeThreadForSupervision,
  supervisionActivitySummary,
  supervisionNudgeText,
  type ThreadSupervisionDecision,
} from "./ThreadSupervisionPolicy.ts";

export const THREAD_SUPERVISION_SWEEP_INTERVAL = "1 minute";
const PLAN_ACTIVITY_KINDS = ["turn.plan.updated"] as const;

export class ThreadSupervisionReactor extends Context.Service<
  ThreadSupervisionReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    /** Run one sweep now (tests, and a hook for event-driven wakeups later). */
    readonly sweep: Effect.Effect<void>;
    readonly drain: Effect.Effect<void>;
  }
>()("t3/orchestration/ThreadSupervisionReactor") {}

export const make = Effect.gen(function* () {
  const engine = yield* OrchestrationEngine.OrchestrationEngineService;
  const snapshots = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
  const crypto = yield* Crypto.Crypto;

  const commandId = (tag: string) =>
    crypto.randomUUIDv4.pipe(
      Effect.map((uuid) => CommandId.make(`server:supervision-${tag}:${uuid}`)),
    );
  const eventId = crypto.randomUUIDv4.pipe(Effect.map(EventId.make));
  const messageId = crypto.randomUUIDv4.pipe(Effect.map(MessageId.make));

  const appendActivity = Effect.fn("ThreadSupervisionReactor.appendActivity")(function* (input: {
    readonly threadId: ThreadId;
    readonly tone: "info" | "error";
    readonly kind: string;
    readonly summary: string;
    readonly payload: Record<string, unknown>;
    readonly createdAt: string;
  }) {
    yield* engine.dispatch({
      type: "thread.activity.append",
      commandId: yield* commandId("activity"),
      threadId: input.threadId,
      activity: {
        id: yield* eventId,
        tone: input.tone,
        kind: input.kind,
        summary: input.summary,
        payload: input.payload,
        turnId: null,
        createdAt: input.createdAt,
      },
      createdAt: input.createdAt,
    });
  });

  const applyDecision = Effect.fn("ThreadSupervisionReactor.applyDecision")(function* (input: {
    readonly thread: OrchestrationThreadShell & { readonly supervision: ThreadSupervision };
    readonly decision: ThreadSupervisionDecision;
    readonly snapshotSequence: number;
    readonly now: string;
  }) {
    const { thread, decision, now } = input;
    const supervisorThreadId = thread.supervision.supervisorThreadId;

    // Record first: if the thread moved since the sweep read it, the engine
    // rejects this and nothing else happens.
    yield* engine.dispatch({
      type: "thread.supervision.record",
      commandId: yield* commandId(decision.action),
      threadId: thread.id,
      snapshotSequence: input.snapshotSequence,
      action: decision.action,
      step: decision.step,
      ...(decision.action === "hold" ? { reason: decision.reason } : {}),
    });

    const summary = supervisionActivitySummary(decision, { threadTitle: thread.title });
    const activityPayload = {
      threadId: thread.id,
      supervisorThreadId,
      action: decision.action,
      step: decision.step,
      ...(decision.action === "hold" ? { reason: decision.reason } : {}),
      ...(decision.action === "resume" ? { idleMs: decision.idleMs } : {}),
    };
    const tone = decision.action === "hold" ? "error" : "info";
    const kind = `supervision.${decision.action}`;

    const nudge = supervisionNudgeText(decision);
    if (nudge !== null) {
      yield* engine.dispatch({
        type: "thread.turn.start",
        commandId: yield* commandId("nudge"),
        threadId: thread.id,
        message: {
          messageId: yield* messageId,
          role: "user",
          text: nudge,
          attachments: [],
        },
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        ...(supervisorThreadId !== null ? { origin: { threadId: supervisorThreadId } } : {}),
        createdAt: now,
      });
    }

    yield* appendActivity({
      threadId: thread.id,
      tone,
      kind,
      summary,
      payload: activityPayload,
      createdAt: now,
    });
    if (supervisorThreadId !== null) {
      yield* appendActivity({
        threadId: supervisorThreadId,
        tone,
        kind,
        summary,
        payload: activityPayload,
        createdAt: now,
      });
    }
  });

  const superviseThread = Effect.fn("ThreadSupervisionReactor.superviseThread")(function* (input: {
    readonly thread: OrchestrationThreadShell & { readonly supervision: ThreadSupervision };
    readonly snapshotSequence: number;
    readonly now: string;
  }) {
    const { thread, now } = input;
    const observation = observeThreadForSupervision(thread, now);
    if (observation === null) return;

    // Only a thread that looks wrong pays for a detail read.
    const detail = yield* snapshots.getThreadDetailById(thread.id, {
      activityKinds: PLAN_ACTIVITY_KINDS,
    });
    if (Option.isNone(detail)) return;
    const step = currentPlanStep(latestPlanFromActivities(detail.value.activities));

    const decision = decideSupervisionAction({
      supervision: thread.supervision,
      observation,
      step,
      now,
    });
    if (decision === null) return;
    yield* applyDecision({ thread, decision, snapshotSequence: input.snapshotSequence, now });
  });

  const sweep = Effect.fn("ThreadSupervisionReactor.sweep")(function* () {
    const snapshot = yield* snapshots.getShellSnapshot();
    const now = DateTime.formatIso(yield* DateTime.now);
    const candidates = snapshot.threads.filter(isSupervisionCandidate);
    yield* Effect.forEach(
      candidates,
      (thread) =>
        superviseThread({ thread, snapshotSequence: snapshot.snapshotSequence, now }).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.logWarning("thread supervision skipped", {
                  threadId: thread.id,
                  cause: Cause.pretty(cause),
                }),
          ),
        ),
      { concurrency: 4, discard: true },
    );
  });

  const worker = yield* makeDrainableWorker(() =>
    sweep().pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning("thread supervision sweep failed", {
              cause: Cause.pretty(cause),
            }),
      ),
    ),
  );

  const runSweep = Effect.gen(function* () {
    yield* worker.enqueue(undefined);
    yield* worker.drain;
  });

  const start: ThreadSupervisionReactor["Service"]["start"] = Effect.fn(
    "ThreadSupervisionReactor.start",
  )(function* () {
    yield* forkParked(
      runSweep.pipe(
        Effect.repeat(Schedule.spaced(THREAD_SUPERVISION_SWEEP_INTERVAL)),
        Effect.asVoid,
      ),
    );
  });

  return {
    start,
    sweep: runSweep,
    drain: worker.drain,
  } satisfies ThreadSupervisionReactor["Service"];
});

export const layer = Layer.effect(ThreadSupervisionReactor, make);
