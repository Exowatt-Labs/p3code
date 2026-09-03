/**
 * Exowatt: pure decision logic for the quiet server-side thread supervisor.
 *
 * The supervisor is a backstop, not a narrator. It looks at a supervised
 * thread and answers one question: is anything wrong, and if so what is the
 * one thing to do about it. Two conditions count as wrong:
 *
 * - crashed: the latest turn (or the session) ended in an error.
 * - idle: the latest turn completed more than `idleThresholdMs` ago while the
 *   thread's last plan still has unfinished steps.
 *
 * Anything that looks like the thread is waiting on a human — pending
 * approvals, pending user input, an actionable proposed plan, a user message
 * newer than the last turn, a turn the user interrupted — is not the
 * supervisor's business and yields no observation.
 *
 * Counters are scoped to `step`: a changed step means progress, so the
 * decider resets them. Within one step the policy allows at most
 * `maxSessionRestarts` restarts and `maxFailuresPerStep` interventions in
 * total before it gives up and places a hold for the user.
 *
 * @module ThreadSupervisionPolicy
 */
import type { OrchestrationThreadShell, ThreadSupervision } from "@t3tools/contracts";

export type ThreadSupervisionObservation =
  | { readonly kind: "crashed"; readonly since: string }
  | { readonly kind: "idle"; readonly since: string };

export type ThreadSupervisionDecision =
  | { readonly action: "resume"; readonly step: string | null; readonly idleMs: number }
  | { readonly action: "restart"; readonly step: string | null }
  | {
      readonly action: "hold";
      readonly step: string | null;
      readonly reason: ThreadSupervisionHoldReason;
    };

export type ThreadSupervisionHoldReason = "restart-limit" | "failure-limit";

export interface PlanStepLike {
  readonly step: string;
  readonly status: string;
}

/** Threads the sweep should even look at. */
export function isSupervisionCandidate(
  thread: OrchestrationThreadShell,
): thread is OrchestrationThreadShell & { readonly supervision: ThreadSupervision } {
  return (
    thread.supervision != null && thread.supervision.hold === null && thread.archivedAt === null
  );
}

/**
 * Classify a supervised thread as crashed, idle, or fine. `now` is ISO-8601.
 * Returns null when nothing is wrong or when the thread is waiting on a human.
 */
export function observeThreadForSupervision(
  thread: OrchestrationThreadShell,
  now: string,
): ThreadSupervisionObservation | null {
  const supervision = thread.supervision;
  if (supervision == null || supervision.hold !== null || thread.archivedAt !== null) return null;
  if (
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    thread.hasActionableProposedPlan
  ) {
    return null;
  }
  const latestTurn = thread.latestTurn;
  const session = thread.session;
  if (latestTurn === null) return null;
  if (latestTurn.state === "running" || session?.status === "running") return null;
  if (session?.status === "starting") return null;

  // A user message newer than the latest turn means someone is already
  // driving; the supervisor never talks over a human.
  const turnRef = latestTurn.completedAt ?? latestTurn.startedAt ?? latestTurn.requestedAt;
  if (thread.latestUserMessageAt !== null && thread.latestUserMessageAt > turnRef) return null;

  // Act at most once per settled turn: the supervisor's own nudge starts a
  // new turn, and only that turn's outcome can warrant the next action.
  if (supervision.lastActionAt !== null && supervision.lastActionAt >= turnRef) return null;

  if (latestTurn.state === "error" || session?.status === "error") {
    return { kind: "crashed", since: turnRef };
  }
  if (latestTurn.state !== "completed") return null; // interrupted: the user stopped it.
  const settledAt = latestTurn.completedAt;
  if (settledAt === null) return null;
  const idleMs = Date.parse(now) - Date.parse(settledAt);
  if (!Number.isFinite(idleMs) || idleMs < supervision.policy.idleThresholdMs) return null;
  return { kind: "idle", since: settledAt };
}

/**
 * The current step of a plan, or null when the plan is finished or absent.
 * Mirrors ThreadPlanProgress: the in-progress step, else the first pending one.
 */
export function currentPlanStep(plan: ReadonlyArray<PlanStepLike> | null): string | null {
  if (plan === null || plan.length === 0) return null;
  const current =
    plan.find((entry) => entry.status === "inProgress") ??
    plan.find((entry) => entry.status !== "completed");
  if (current === undefined) return null;
  const step = current.step.trim();
  return step.length > 0 ? step : null;
}

/**
 * Pull the latest `turn.plan.updated` payload out of a thread's activities.
 * Returns null when the thread never published a plan.
 */
export function latestPlanFromActivities(
  activities: ReadonlyArray<{
    readonly kind: string;
    readonly payload: unknown;
    readonly createdAt: string;
    readonly sequence?: number | undefined;
  }>,
): ReadonlyArray<PlanStepLike> | null {
  let latest: {
    readonly plan: ReadonlyArray<PlanStepLike>;
    readonly order: readonly [number, string];
  } | null = null;
  for (const activity of activities) {
    if (activity.kind !== "turn.plan.updated") continue;
    const plan = planFromPayload(activity.payload);
    if (plan === null) continue;
    const order = [activity.sequence ?? -1, activity.createdAt] as const;
    if (
      latest === null ||
      order[0] > latest.order[0] ||
      (order[0] === latest.order[0] && order[1] >= latest.order[1])
    ) {
      latest = { plan, order };
    }
  }
  return latest?.plan ?? null;
}

function planFromPayload(payload: unknown): ReadonlyArray<PlanStepLike> | null {
  if (typeof payload !== "object" || payload === null) return null;
  const raw = (payload as { readonly plan?: unknown }).plan;
  if (!Array.isArray(raw)) return null;
  const steps: Array<PlanStepLike> = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const { step, status } = entry as { readonly step?: unknown; readonly status?: unknown };
    if (typeof step !== "string" || typeof status !== "string") continue;
    steps.push({ step, status });
  }
  return steps;
}

/**
 * Decide what to do about an observation. `step` is the progress signature
 * observed now (null when the thread has no unfinished plan step).
 *
 * Returns null when the observation does not warrant anything — today that is
 * only an idle thread whose plan is complete or absent: it is simply done.
 */
export function decideSupervisionAction(input: {
  readonly supervision: ThreadSupervision;
  readonly observation: ThreadSupervisionObservation;
  readonly step: string | null;
  readonly now: string;
}): ThreadSupervisionDecision | null {
  const { supervision, observation, step } = input;
  const { policy } = supervision;
  // Counters only carry over within the same step (the decider resets them
  // otherwise), so evaluate the limits against the counts that will apply.
  const sameStep = step === supervision.step;
  const failureCount = sameStep ? supervision.failureCount : 0;
  const restartCount = sameStep ? supervision.restartCount : 0;

  if (observation.kind === "crashed") {
    if (restartCount >= policy.maxSessionRestarts) {
      return { action: "hold", step, reason: "restart-limit" };
    }
    if (failureCount >= policy.maxFailuresPerStep) {
      return { action: "hold", step, reason: "failure-limit" };
    }
    return { action: "restart", step };
  }

  // idle: only an unfinished plan is worth waking the thread for.
  if (step === null) return null;
  if (failureCount >= policy.maxFailuresPerStep) {
    return { action: "hold", step, reason: "failure-limit" };
  }
  return {
    action: "resume",
    step,
    idleMs: Math.max(0, Date.parse(input.now) - Date.parse(observation.since)),
  };
}

const MINUTE_MS = 60_000;

/** The fixed, non-planning nudge the supervisor sends to wake a thread. */
export function supervisionNudgeText(decision: ThreadSupervisionDecision): string | null {
  switch (decision.action) {
    case "resume": {
      const minutes = Math.max(1, Math.round(decision.idleMs / MINUTE_MS));
      return (
        `[supervisor] This thread has been idle for ${minutes} minute${minutes === 1 ? "" : "s"} ` +
        `with an unfinished plan (current step: ${decision.step}). ` +
        `Continue with the remaining plan steps. If you are blocked, stop and say exactly what you need.`
      );
    }
    case "restart":
      return (
        `[supervisor] The previous turn ended in an error. ` +
        `Resume from where you left off${decision.step === null ? "" : ` (current step: ${decision.step})`} ` +
        `and finish the remaining work. If the same error recurs, stop and say exactly what you need.`
      );
    case "hold":
      return null;
  }
}

/** One-line summary for the supervision activity on the supervised thread. */
export function supervisionActivitySummary(
  decision: ThreadSupervisionDecision,
  input: { readonly threadTitle: string },
): string {
  switch (decision.action) {
    case "resume":
      return `Supervisor resumed idle thread "${input.threadTitle}"`;
    case "restart":
      return `Supervisor restarted crashed thread "${input.threadTitle}"`;
    case "hold":
      return decision.reason === "restart-limit"
        ? `Supervisor stopped restarting "${input.threadTitle}": session keeps crashing — needs you`
        : `Supervisor stopped intervening on "${input.threadTitle}": no progress on the same step — needs you`;
  }
}
