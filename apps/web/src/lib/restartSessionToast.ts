import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import type { ThreadSessionRestartOutcome } from "../hooks/useThreadActions";
import type { RestartProviderSessionsResult } from "./restartProviderSessions";

/** Toast the outcome of a per-thread restart; interrupted commands stay quiet. */
export function toastThreadSessionRestart(
  result: AtomCommandResult<ThreadSessionRestartOutcome, unknown>,
): void {
  if (result._tag === "Failure") {
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: "Could not restart session",
        description: error instanceof Error ? error.message : "An error occurred.",
      }),
    );
    return;
  }
  if (result._tag !== "Success" || result.value === "cancelled") return;
  toastManager.add(
    stackedThreadToast(
      result.value === "restart-requested"
        ? {
            type: "success",
            title: "Session restarted",
            description: "The next message will start a fresh provider session.",
          }
        : result.value === "restart-forced"
          ? {
              type: "success",
              title: "Session restarted",
              description:
                "The in-flight turn was interrupted; the next message starts a fresh provider session.",
            }
          : {
              type: "info",
              title: "No session to restart",
              description: "This thread has no live session; the next message starts a fresh one.",
            },
    ),
  );
}

/** Toast the counts from a fan-out restart. */
export function toastProviderSessionsRestart(result: RestartProviderSessionsResult): void {
  const details = [
    `${result.restarted} restarted`,
    ...(result.skippedRunning > 0 ? [`${result.skippedRunning} running skipped`] : []),
    ...(result.failed > 0 ? [`${result.failed} failed`] : []),
  ].join(" · ");
  toastManager.add(
    stackedThreadToast({
      type: result.failed > 0 ? "error" : result.restarted > 0 ? "success" : "info",
      title:
        result.restarted > 0
          ? `Restarted ${result.restarted} Phi session${result.restarted === 1 ? "" : "s"}`
          : "No idle Phi sessions to restart",
      description: details,
    }),
  );
}
