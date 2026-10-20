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

/**
 * The held queued runs that a completed newer run has overtaken. A held queue
 * waits for the user, but a message sent or forwarded to the idle thread
 * starts past it; once that newer run completes, the thread has moved on and
 * the older messages would otherwise wait forever, unseen, and block settling.
 * They drain instead. A newer run that was stopped, failed or cancelled keeps
 * the hold, and so does an automatic run (a notification, a delegated
 * completion or a scheduled/webhook task), which nobody sent to the thread.
 */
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
