import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { resolveThreadWorkingStartedAt } from "@t3tools/client-runtime/state/models";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";

import type { HubArtifact, HubOutputs } from "~/lib/hubArtifacts";
import { compareHubArtifacts } from "~/lib/hubArtifacts";

export type ExowattThreadStatusTone =
  | "needs-you"
  | "working"
  | "waiting"
  | "failed"
  | "snoozed"
  | "done"
  | "idle";

export interface ExowattThreadStatus {
  readonly tone: ExowattThreadStatusTone;
  readonly label: string;
  readonly detail: string | null;
  /** `elapsed` counts up from `at`, `ago` is a past moment, `until` a future one. */
  readonly time: { readonly at: string; readonly kind: "elapsed" | "ago" | "until" } | null;
}

type StatusShell = Pick<
  EnvironmentThreadShell,
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingSubagentRequest"
  | "hasAwaitingHumanHandback"
  | "hasActionableProposedPlan"
  | "interactionMode"
  | "runtime"
  | "latestRun"
  | "blockedOnThreadWait"
  | "pendingBackgroundTasks"
  | "snoozedUntil"
> & {
  readonly source: Pick<EnvironmentThreadShell["source"], "latestWorkspaceState">;
};

const at = (value: string | null | undefined, kind: "elapsed" | "ago" | "until") =>
  value ? { at: value, kind } : null;

/** What the thread is doing or waiting on, most urgent first; the card's first line. */
export function resolveExowattThreadStatus(
  thread: StatusShell,
  nowMs: number,
): ExowattThreadStatus {
  const finishedAt = at(thread.latestRun?.completedAt, "ago");
  if (thread.hasPendingApprovals || thread.pendingSubagentRequest === "approval") {
    return { tone: "needs-you", label: "Needs your approval", detail: null, time: null };
  }
  if (
    thread.hasPendingUserInput ||
    thread.hasAwaitingHumanHandback ||
    thread.pendingSubagentRequest === "user_input"
  ) {
    const question = thread.hasAwaitingHumanHandback
      ? thread.source.latestWorkspaceState?.question?.trim() || null
      : null;
    return { tone: "needs-you", label: "Waiting on you", detail: question, time: finishedAt };
  }
  const status = thread.runtime?.status;
  const tasks = thread.pendingBackgroundTasks.length;
  const taskDetail = tasks === 0 ? null : `${tasks} background task${tasks === 1 ? "" : "s"}`;
  if (status === "running" && thread.blockedOnThreadWait === true) {
    return { tone: "waiting", label: "Waiting on another thread", detail: null, time: null };
  }
  if (status === "running" || status === "waiting") {
    return {
      tone: "working",
      label: "Working",
      detail: taskDetail,
      time: at(resolveThreadWorkingStartedAt(thread), "elapsed"),
    };
  }
  if (status === "preparing" || status === "starting" || status === "queued") {
    return { tone: "working", label: "Starting", detail: null, time: null };
  }
  if (backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks)) {
    return { tone: "waiting", label: "Waiting on background work", detail: taskDetail, time: null };
  }
  const runStatus = thread.latestRun?.status;
  if (runStatus === "failed") {
    return {
      tone: "failed",
      label: "Failed",
      detail: thread.runtime?.lastError?.trim() || null,
      time: finishedAt,
    };
  }
  if (thread.snoozedUntil !== null && Date.parse(thread.snoozedUntil) > nowMs) {
    return {
      tone: "snoozed",
      label: "Snoozed",
      detail: null,
      time: at(thread.snoozedUntil, "until"),
    };
  }
  if (thread.interactionMode === "plan" && thread.hasActionableProposedPlan) {
    return { tone: "needs-you", label: "Plan ready for review", detail: null, time: finishedAt };
  }
  if (runStatus === "interrupted" || runStatus === "cancelled" || runStatus === "rolled_back") {
    return { tone: "idle", label: "Stopped", detail: null, time: finishedAt };
  }
  if (runStatus === "completed") {
    return { tone: "done", label: "Finished", detail: null, time: finishedAt };
  }
  return { tone: "idle", label: "No runs yet", detail: null, time: null };
}

/**
 * Most of Collin's threads never touch git, so git rows wait until this one has a branch, a
 * worktree or a pull request.
 */
export function exowattThreadTouchedGit(
  thread: Pick<
    EnvironmentThreadShell,
    "branch" | "worktreePath" | "pullRequests" | "linkedPullRequest" | "branchPullRequest"
  > | null,
): boolean {
  return (
    thread !== null &&
    (thread.branch !== null ||
      thread.worktreePath !== null ||
      thread.pullRequests.length > 0 ||
      (thread.linkedPullRequest ?? null) !== null ||
      (thread.branchPullRequest ?? null) !== null)
  );
}

/**
 * The outputs a reader opens: pinned first, then newest. Code edits and commits live in Diff, and
 * linked pull requests have their own rows; pull requests only mentioned in chat show here.
 */
export function exowattThreadDetailsOutputs(
  outputs: HubOutputs,
  limit: number,
  linkedPullRequestKeys: ReadonlySet<string>,
): { readonly rows: readonly HubArtifact[]; readonly total: number } {
  const rest = [
    ...outputs.pullRequests.filter((artifact) => !linkedPullRequestKeys.has(artifact.key)),
    ...outputs.previews,
    ...outputs.files.flatMap((group) => group.artifacts),
    ...outputs.links,
    ...outputs.attachments,
    ...outputs.notes,
  ].sort(compareHubArtifacts);
  const all = [...outputs.pinned, ...rest];
  return { rows: all.slice(0, limit), total: all.length };
}
