import type {
  EnvironmentId,
  ExowattFeadsAgentwatchSnapshot,
  ExowattFeadsInboxSnapshot,
  ExowattFeadsMyIssuesSnapshot,
  ExowattFeadsStatus,
} from "@t3tools/contracts";

import { usePrimaryEnvironment } from "../state/environments";
import { exowattFeadsEnvironment } from "../state/exowattFeads";
import { useEnvironmentQuery } from "../state/query";

export interface ExowattFeadsStatusView {
  readonly environmentId: EnvironmentId | null;
  /** `null` until the first snapshot arrives or when no server is connected. */
  readonly status: ExowattFeadsStatus | null;
  /** Subscription failure, e.g. a server that predates the feads integration. */
  readonly error: string | null;
  readonly isPending: boolean;
}

/**
 * Live feads status for the primary server: configured or not, who the token
 * resolves to, and the poller's last result. Shared by Settings › Integrations
 * and the /agents panels; one subscription serves both.
 */
export function useExowattFeadsStatus(): ExowattFeadsStatusView {
  const primaryEnvironment = usePrimaryEnvironment();
  const environmentId = primaryEnvironment?.environmentId ?? null;
  const query = useEnvironmentQuery(
    environmentId === null ? null : exowattFeadsEnvironment.status({ environmentId, input: {} }),
  );
  return {
    environmentId,
    status: query.data,
    error: query.error,
    isPending: query.isPending,
  };
}

export interface ExowattFeadsFeedView<S> {
  readonly environmentId: EnvironmentId | null;
  readonly snapshot: S | null;
  readonly error: string | null;
  readonly isPending: boolean;
}

export interface ExowattFeadsFeedOptions {
  /** `false` drops the subscription (a folded panel, an unconfigured server). Default true. */
  readonly enabled?: boolean;
}

function useFeed<S>(
  select: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: Record<string, never>;
  }) => Parameters<typeof useEnvironmentQuery<S, unknown>>[0],
  options?: ExowattFeadsFeedOptions,
): ExowattFeadsFeedView<S> {
  const primaryEnvironment = usePrimaryEnvironment();
  const environmentId = primaryEnvironment?.environmentId ?? null;
  const enabled = options?.enabled ?? true;
  const query = useEnvironmentQuery<S, unknown>(
    environmentId === null || !enabled ? null : select({ environmentId, input: {} }),
  );
  return { environmentId, snapshot: query.data, error: query.error, isPending: query.isPending };
}

/** Who is active on the board right now (feads Agentwatch), via the server poller. */
export function useExowattFeadsAgentwatch(
  options?: ExowattFeadsFeedOptions,
): ExowattFeadsFeedView<ExowattFeadsAgentwatchSnapshot> {
  return useFeed(exowattFeadsEnvironment.agentwatch, options);
}

/** The configured actor's in-progress beads across boards. */
export function useExowattFeadsMyIssues(
  options?: ExowattFeadsFeedOptions,
): ExowattFeadsFeedView<ExowattFeadsMyIssuesSnapshot> {
  return useFeed(exowattFeadsEnvironment.myIssues, options);
}

/** The configured actor's unread notifications. */
export function useExowattFeadsInbox(
  options?: ExowattFeadsFeedOptions,
): ExowattFeadsFeedView<ExowattFeadsInboxSnapshot> {
  return useFeed(exowattFeadsEnvironment.inbox, options);
}
