// Exowatt distro: where a thread stands for an agent, shared by the Threads toolkit
// (`thread_status`, `thread_listen`) and the thread-watch reactor so both read one definition
// of "milestone". Pure, so the tests need no orchestrator.
import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
  ThreadsLatestRun,
  ThreadsMilestone,
  ThreadsPendingRequest,
  ThreadsThreadState,
  ThreadsThreadStatus,
  ThreadsThreadSummary,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";

const RUNNING_STATUSES: ReadonlySet<OrchestrationV2ThreadShell["status"]> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);
type Shell = OrchestrationV2ThreadShell;

export const iso = (value: DateTime.DateTime) => DateTime.formatIso(value);
export const isoOrNull = (value: DateTime.DateTime | null | undefined) =>
  value === null || value === undefined ? null : DateTime.formatIso(value);

/** Mirrors the client shell model: any pending request except a user question or auth refresh. */
const hasPendingApprovals = (shell: Shell) =>
  shell.pendingRuntimeRequest !== null &&
  shell.pendingRuntimeRequest.kind !== "user_input" &&
  shell.pendingRuntimeRequest.kind !== "auth_refresh";
const hasPendingUserInput = (shell: Shell) => shell.pendingRuntimeRequest?.kind === "user_input";
const hasPhiHandback = (shell: Shell) =>
  shell.latestWorkspaceState?.endState === "awaiting-human" &&
  (shell.activityRunStatus ?? null) === null &&
  !RUNNING_STATUSES.has(shell.status);

/**
 * Where a thread stands from an agent's point of view. Pure, so the tests and
 * `thread_listen` share one definition of "milestone".
 */
export function threadsThreadState(shell: Shell): ThreadsThreadState {
  if (shell.archivedAt !== null) return "archived";
  if (
    hasPendingApprovals(shell) ||
    hasPendingUserInput(shell) ||
    hasPhiHandback(shell) ||
    shell.hasActionableProposedPlan
  ) {
    return "needs-you";
  }
  if ((shell.activityRunStatus ?? null) !== null || RUNNING_STATUSES.has(shell.status)) {
    return "running";
  }
  if (shell.status === "failed") return "failed";
  if (shell.status === "completed") return "finished";
  return "idle";
}

export function threadsLatestRun(shell: Shell): ThreadsLatestRun | null {
  if (shell.latestRunId === null) return null;
  return {
    runId: shell.latestRunId,
    status: shell.status,
    requestedAt: isoOrNull(shell.latestRunRequestedAt),
    startedAt: isoOrNull(shell.latestRunStartedAt),
    completedAt: isoOrNull(shell.latestRunCompletedAt),
  };
}

export function threadsThreadSummary(shell: Shell): ThreadsThreadSummary {
  return {
    threadId: shell.id,
    projectId: shell.projectId,
    title: shell.title,
    state: threadsThreadState(shell),
    latestRun: threadsLatestRun(shell),
    lastError: shell.lastError ?? null,
    hasPendingApprovals: hasPendingApprovals(shell),
    hasPendingUserInput: hasPendingUserInput(shell),
    hasActionableProposedPlan: shell.hasActionableProposedPlan,
    providerInstanceId: shell.providerInstanceId,
    model: shell.modelSelection.model,
    createdBy: shell.createdBy,
    creationSource: shell.creationSource,
    parentThreadId: shell.lineage.parentThreadId,
    relationshipToParent: shell.lineage.relationshipToParent,
    settled: shell.settledOverride === "settled",
    settledAt: shell.settledOverride === "settled" ? isoOrNull(shell.settledAt) : null,
    settledOverride: shell.settledOverride,
    updatedAt: iso(shell.updatedAt),
  };
}

export function threadsThreadStatus(
  shell: Shell,
  pendingRequests: ReadonlyArray<ThreadsPendingRequest> = [],
): ThreadsThreadStatus {
  return { ...threadsThreadSummary(shell), pendingRequests };
}
const nonEmpty = (value: string | undefined | null): value is string =>
  value !== undefined && value !== null && value.trim().length > 0;

/**
 * The approvals and questions a thread is still waiting on, in the words it
 * used: pending runtime requests joined to the request items that carry the
 * prompt. Same join as the client's `derivePendingThreadRequests`.
 */
export function threadsPendingRequests(
  projection: Pick<OrchestrationV2ThreadProjection, "runtimeRequests" | "turnItems">,
): ReadonlyArray<ThreadsPendingRequest> {
  const requests: ThreadsPendingRequest[] = [];
  for (const request of projection.runtimeRequests) {
    if (request.status !== "pending") continue;
    if (request.kind === "user_input") {
      const item = projection.turnItems.findLast(
        (candidate) =>
          candidate.type === "user_input_request" && candidate.requestId === request.id,
      );
      if (item === undefined || item.type !== "user_input_request") continue;
      requests.push({
        requestId: request.id,
        kind: "question",
        prompt:
          item.questions.length > 0
            ? item.questions.map((question) => question.question).join("\n")
            : "Question asked",
        options: item.questions.flatMap((question) =>
          question.options.map((option) => option.label),
        ),
        questionIds: item.questions.map((question) => question.id),
      });
      continue;
    }
    if (request.kind === "auth_refresh" || request.kind === "dynamic_tool_call") continue;
    const item = projection.turnItems.findLast(
      (candidate) => candidate.type === "approval_request" && candidate.requestId === request.id,
    );
    const approval = item?.type === "approval_request" ? item : undefined;
    requests.push({
      requestId: request.id,
      kind: "approval",
      prompt:
        [approval?.prompt, approval?.appName, approval?.title].find(nonEmpty)?.trim() ??
        `Approval requested (${request.kind})`,
      options: (approval?.options ?? []).map((option) => option.label),
      questionIds: [],
    });
  }
  return requests;
}

/** A listener returns on these; `running`/`idle` keep it attached. */
export function threadsMilestone(
  state: ThreadsThreadState,
): Exclude<ThreadsMilestone, "timeout"> | null {
  switch (state) {
    case "finished":
    case "archived":
      return "finished";
    case "needs-you":
      return "needs-you";
    case "failed":
      return "failed";
    case "running":
    case "idle":
      return null;
  }
}

/**
 * The one line a listener reports: the milestone first, then the thread, then
 * only what the user needs to act on.
 */
export function threadsListenSummary(
  milestone: ThreadsMilestone,
  status: ThreadsThreadStatus,
): string {
  const head = `${milestone}: "${status.title}"`;
  switch (milestone) {
    case "needs-you": {
      const waiting = status.hasPendingApprovals
        ? "waiting for an approval"
        : status.hasPendingUserInput
          ? "waiting for an answer"
          : status.pendingRequests.some((request) => request.kind === "handback")
            ? "waiting for your reply (use thread_forward)"
            : "has a plan to review";
      const asked = status.pendingRequests
        .map((request) =>
          request.options.length > 0
            ? `${request.prompt} (${request.options.join(" / ")})`
            : request.prompt,
        )
        .join("; ");
      return asked.length > 0 ? `${head}: ${waiting}: ${asked}` : `${head}: ${waiting}`;
    }
    case "failed":
      return status.lastError
        ? `${head}: ${status.lastError}`
        : `${head}: the last run ended in an error`;
    case "timeout":
      return `${head}: still ${status.state}, no milestone yet`;
    case "finished":
      return head;
  }
}

/**
 * The thread's open approvals and questions. Skipped unless the shell says
 * something is pending, so `thread_listen`'s re-reads stay cheap.
 */
export const readThreadsPendingRequests = Effect.fn("ThreadsToolkit.readPendingRequests")(
  function* (shell: Shell) {
    const handback: ReadonlyArray<ThreadsPendingRequest> = hasPhiHandback(shell)
      ? [
          {
            kind: "handback",
            prompt:
              shell.latestWorkspaceState?.question?.trim() || "Phi is waiting on your decision.",
            options: [],
            questionIds: [],
          },
        ]
      : [];
    if (shell.pendingRuntimeRequest === null) return handback;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const projection = yield* threads.getProjectThreadRecords(
      { projectId: shell.projectId, threadId: shell.id },
      ["runtimeRequests", "turnItems"],
      { turnItemTypes: ["approval_request", "user_input_request"] },
    );
    return [...threadsPendingRequests(projection), ...handback];
  },
);
