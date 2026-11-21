import type { EnvironmentId, ExowattFluxbotsStatus } from "@t3tools/contracts";

import { usePrimaryEnvironmentId } from "../state/environments";
import { exowattFluxbotsEnvironment } from "../state/exowattFluxbots";
import { useEnvironmentQuery } from "../state/query";

export interface ExowattFluxbotsStatusView {
  /** The primary environment: the token lives in its secret store. */
  readonly environmentId: EnvironmentId | null;
  readonly status: ExowattFluxbotsStatus | null;
  /** Request failure, e.g. a server that predates the FluxBots integration. */
  readonly error: string | null;
  readonly isPending: boolean;
  readonly refresh: () => void;
}

/** FluxBots status for the primary server. Pass `false` to read nothing (the section is off). */
export function useExowattFluxbotsStatus(enabled = true): ExowattFluxbotsStatusView {
  // Only the id: the presentation is not needed, and the off path should read nothing else.
  const environmentId = usePrimaryEnvironmentId();
  const query = useEnvironmentQuery(
    !enabled || environmentId === null
      ? null
      : exowattFluxbotsEnvironment.status({ environmentId, input: {} }),
  );
  return {
    environmentId,
    status: query.data,
    error: query.error,
    isPending: query.isPending,
    refresh: query.refresh,
  };
}
