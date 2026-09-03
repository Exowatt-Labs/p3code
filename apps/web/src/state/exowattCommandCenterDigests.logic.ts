import type { OrchestrationThreadActivity, TurnId } from "@t3tools/contracts";

export type ExowattCommandCenterDigestTone = "info" | "muted" | "error";

export interface ExowattCommandCenterDigest {
  readonly id: string;
  readonly taskId: string;
  readonly title: string;
  readonly role: string | null;
  readonly model: string | null;
  readonly text: string;
  readonly tone: ExowattCommandCenterDigestTone;
  readonly turnId: TurnId | null;
  readonly createdAt: string;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function activityOrder(
  left: OrchestrationThreadActivity,
  right: OrchestrationThreadActivity,
): number {
  if (
    left.sequence !== undefined &&
    right.sequence !== undefined &&
    left.sequence !== right.sequence
  ) {
    return left.sequence - right.sequence;
  }
  return left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id);
}

function digestTone(
  activity: OrchestrationThreadActivity,
  status: unknown,
): ExowattCommandCenterDigestTone {
  if (activity.tone === "error" || status === "failed") return "error";
  if (status === "stopped" || status === "cancelled" || status === "interrupted") return "muted";
  return "info";
}

/**
 * Project persisted agent completions into report cards for the Command Center.
 *
 * `resultOrigin: "subagent-results"` is the explicit Phi source marker;
 * `agentKind: "agent"` is the server's authoritative task classification.
 * Legacy unstamped rows and ordinary task completions never become digests.
 * Phi may emit a bare completion followed by an enriched result; the latest
 * non-empty result wins per task.
 */
export function deriveExowattCommandCenterDigests(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
): ReadonlyArray<ExowattCommandCenterDigest> {
  const byTaskId = new Map<string, ExowattCommandCenterDigest>();

  for (const activity of [...activities].sort(activityOrder)) {
    if (activity.kind !== "task.completed") continue;
    const payload = record(activity.payload);
    if (
      payload?.resultOrigin !== "subagent-results" ||
      payload.agentKind !== "agent" ||
      payload.taskType === "local_workflow" ||
      payload.workflowName !== undefined ||
      payload.phaseIndex !== undefined
    ) {
      continue;
    }

    const taskId = text(payload.taskId);
    const status = payload.status;
    const summary = text(payload.summary);
    const error = text(payload.error);
    const digestText = status === "failed" ? (error ?? summary) : (summary ?? error);
    if (!taskId || !digestText) continue;

    const title = text(payload.title) ?? text(payload.role) ?? "Subagent";
    byTaskId.set(taskId, {
      id: `command-center-digest:${taskId}`,
      taskId,
      title,
      role: text(payload.role),
      model: text(payload.model),
      text: digestText,
      tone: digestTone(activity, status),
      turnId: activity.turnId ?? null,
      createdAt: activity.createdAt,
    });
  }

  return [...byTaskId.values()].sort(
    (left, right) =>
      left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
  );
}
