import type { EnvironmentId, ExowattFluxbotsStatus } from "@t3tools/contracts";

import { usePrimaryEnvironment } from "../state/environments";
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
  const primaryEnvironment = usePrimaryEnvironment();
  const environmentId = primaryEnvironment?.environmentId ?? null;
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
