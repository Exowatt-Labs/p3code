import { useEffect, useRef } from "react";
import { resolveP3PetActivity, type P3PetActivityInput } from "./activity";
import { setPetActivity } from "./vendor/react/activityStore";

/** The sole P3 thread adapter; all providers and remote threads use the same signals. */
export function useP3PetActivity(input: P3PetActivityInput) {
  const previous = useRef<P3PetActivityInput | null>(null);
  const {
    threadKey,
    isWorking,
    hasPendingApproval,
    hasPendingUserInput,
    latestTurnOutcome,
    completedAt,
    hasThreadError,
  } = input;
  useEffect(() => {
    const next = {
      threadKey,
      isWorking,
      hasPendingApproval,
      hasPendingUserInput,
      latestTurnOutcome,
      completedAt,
      hasThreadError,
    };
    const activity = resolveP3PetActivity(next, previous.current);
    previous.current = next;
    setPetActivity(activity, activity === "success" ? { transientForMs: 2_000 } : undefined);
  }, [
    threadKey,
    isWorking,
    hasPendingApproval,
    hasPendingUserInput,
    latestTurnOutcome,
    completedAt,
    hasThreadError,
  ]);
  useEffect(
    () => () => {
      setPetActivity("idle");
      previous.current = null;
    },
    [],
  );
}
