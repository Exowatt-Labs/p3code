import type { OrchestrationV2Run, OrchestrationV2ThreadProjection } from "@t3tools/contracts";

export function isAutomaticCompletionRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
  run: OrchestrationV2Run,
): boolean {
  return projection.messages.some(
    (message) => message.id === run.userMessageId && message.delegatedCompletion !== undefined,
  );
}

export function queuedRunsInDeliveryOrder(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
): ReadonlyArray<OrchestrationV2Run> {
  const automaticCompletionMessageIds = new Set(
    projection.messages
      .filter((message) => message.delegatedCompletion !== undefined)
      .map((message) => message.id),
  );
  return projection.runs
    .filter((run) => run.status === "queued")
    .toSorted((left, right) => {
      const deliveryPriority =
        Number(automaticCompletionMessageIds.has(right.userMessageId)) -
        Number(automaticCompletionMessageIds.has(left.userMessageId));
      return (
        deliveryPriority ||
        (left.queuePosition ?? left.ordinal) - (right.queuePosition ?? right.ordinal) ||
        left.ordinal - right.ordinal
      );
    });
}

// Held runs a completed newer user run overtook; left held they would block
// settling forever. A stopped, failed or cancelled newer run keeps the hold, as
// does an automatic run (notification, delegated completion, scheduled task).
export function heldRunsOvertakenBy(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
  endedRunId: OrchestrationV2Run["id"],
): ReadonlyArray<OrchestrationV2Run> {
  const endedRun = projection.runs.find((run) => run.id === endedRunId);
  if (endedRun?.status !== "completed") return [];
  const endedMessage = projection.messages.find((message) => message.id === endedRun.userMessageId);
  if (
    endedMessage?.notification !== undefined ||
    endedMessage?.delegatedCompletion !== undefined ||
    endedMessage?.scheduledTaskId !== undefined
  ) {
    return [];
  }
  const held = projection.runs.filter((run) => run.status === "queued" && run.queueHeld === true);
  return held.some((run) => run.ordinal < endedRun.ordinal) ? held : [];
}
