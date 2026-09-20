import type {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";

export interface RestartableProviderSessionThread {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly modelSelection: { readonly instanceId: ProviderInstanceId };
  readonly session: {
    readonly status: string;
    readonly activeTurnId: string | null;
    readonly providerInstanceId?: ProviderInstanceId | undefined;
  } | null;
}

export interface RestartProviderSessionsResult {
  readonly restarted: number;
  readonly failed: number;
  readonly skippedRunning: number;
}

/**
 * Stop every live session for the requested provider driver. A subsequent turn
 * follows the normal session-start path, so this deliberately does not create a
 * second provider restart protocol.
 */
export async function restartProviderSessions(input: {
  readonly threads: ReadonlyArray<RestartableProviderSessionThread>;
  readonly driver: ProviderDriverKind;
  readonly resolveDriver: (
    environmentId: EnvironmentId,
    instanceId: ProviderInstanceId,
  ) => ProviderDriverKind | null;
  readonly stop: (thread: RestartableProviderSessionThread) => Promise<void>;
}): Promise<RestartProviderSessionsResult> {
  let skippedRunning = 0;
  const eligible = input.threads.filter((thread) => {
    const session = thread.session;
    if (session === null || session.status === "stopped") return false;
    const instanceId = session.providerInstanceId ?? thread.modelSelection.instanceId;
    if (input.resolveDriver(thread.environmentId, instanceId) !== input.driver) return false;
    // Any running/starting session is in flight — including one waiting on an
    // approval, which reports `running` with a null activeTurnId.
    if (session.status === "running" || session.status === "starting") {
      skippedRunning += 1;
      return false;
    }
    return true;
  });

  const settled = await Promise.allSettled(eligible.map((thread) => input.stop(thread)));
  const failed = settled.filter((result) => result.status === "rejected").length;
  return {
    restarted: settled.length - failed,
    failed,
    skippedRunning,
  };
}
