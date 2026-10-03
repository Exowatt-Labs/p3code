import {
  ProviderDriverKind,
  type EnvironmentId,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { useCallback, useMemo } from "react";

import { deriveProviderInstanceEntries } from "../providerInstances";
import { useEnvironments } from "../state/environments";
import { useServerConfigs, useThreadShells } from "../state/entities";
import { threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import {
  restartProviderSessions,
  type RestartProviderSessionsResult,
} from "../lib/restartProviderSessions";

/** Exowatt: "Restart all Phi sessions" (Settings › Providers and the command palette). */
export function useRestartPhiSessions(): () => Promise<RestartProviderSessionsResult> {
  const threads = useThreadShells();
  const serverConfigs = useServerConfigs();
  const { environments } = useEnvironments();
  const stopThreadSession = useAtomCommand(threadEnvironment.stopSession, {
    reportFailure: false,
  });
  // Cached shells survive a disconnect; a stop dispatched at an offline
  // environment cannot succeed, so only connected environments take part.
  const connectedEnvironmentIds = useMemo(
    () =>
      new Set(
        environments
          .filter((environment) => environment.connection.phase === "connected")
          .map((environment) => environment.environmentId),
      ),
    [environments],
  );
  const driverByEnvironmentAndInstance = useMemo(() => {
    const result = new Map<string, ProviderDriverKind>();
    for (const [environmentId, config] of serverConfigs) {
      for (const provider of deriveProviderInstanceEntries(config.providers)) {
        result.set(`${environmentId}:${provider.instanceId}`, provider.driverKind);
      }
    }
    return result;
  }, [serverConfigs]);

  return useCallback(
    () =>
      restartProviderSessions({
        threads: threads.filter((thread) => connectedEnvironmentIds.has(thread.environmentId)),
        driver: ProviderDriverKind.make("phi"),
        resolveDriver: (environmentId: EnvironmentId, instanceId: ProviderInstanceId) =>
          driverByEnvironmentAndInstance.get(`${environmentId}:${instanceId}`) ?? null,
        stop: async (thread) => {
          const result = await stopThreadSession({
            environmentId: thread.environmentId,
            input: { threadId: thread.id },
          });
          if (result._tag === "Failure") throw new Error("Failed to stop provider session");
        },
      }),
    [connectedEnvironmentIds, driverByEnvironmentAndInstance, stopThreadSession, threads],
  );
}
