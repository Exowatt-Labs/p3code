/**
 * Exowatt Agents fleet: one derived atom over the existing thread-shell and
 * thread-detail subscriptions. No new RPC, no polling — reading a tracked
 * thread's activities atom is what mounts (and, via its idle TTL, later
 * releases) that thread's ordinary detail subscription, so the fleet page
 * observes exactly the same live stream the chat view does.
 */
import { useAtomValue } from "@effect/atom-react";
import {
  foldSubagentActivities,
  type RuntimeSubagent,
} from "@t3tools/client-runtime/state/subagentRuntime";
import type { OrchestrationThreadActivity } from "@t3tools/contracts";
import { Atom } from "effect/unstable/reactivity";

import { derivePhase } from "../session-logic";
import {
  selectFleetTrackedThreads,
  type ExowattFleetThreadSource,
} from "./exowattAgentFleet.logic";
import { environmentThreadDetails, environmentThreadShells } from "./threads";

const EMPTY_AGENTS: ReadonlyArray<RuntimeSubagent> = Object.freeze([]);

/**
 * The fold is pure and the activities array is replaced wholesale on every
 * change, so its identity is a correct cache key. Keyed weakly so an unloaded
 * thread's array is collected with the state that produced it.
 */
const foldCache = new WeakMap<
  ReadonlyArray<OrchestrationThreadActivity>,
  { readonly sessionLive: boolean; readonly agents: ReadonlyArray<RuntimeSubagent> }
>();

function foldCached(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  sessionLive: boolean,
): ReadonlyArray<RuntimeSubagent> {
  if (activities.length === 0) return EMPTY_AGENTS;
  const cached = foldCache.get(activities);
  if (cached && cached.sessionLive === sessionLive) return cached.agents;
  const agents = foldSubagentActivities(activities, { sessionLive });
  foldCache.set(activities, { sessionLive, agents });
  return agents;
}

export const exowattAgentFleetSourcesAtom = Atom.make(
  (get): ReadonlyArray<ExowattFleetThreadSource> => {
    const shells = get(environmentThreadShells.threadShellsAtom);
    const tracked = selectFleetTrackedThreads(shells, Date.now());
    return tracked.map((shell) => {
      const activities = get(
        environmentThreadDetails.activitiesAtom({
          environmentId: shell.environmentId,
          threadId: shell.id,
        }),
      );
      // The shell's session is authoritative and always loaded; a dead
      // session orphans live agents exactly as the chat view's fold does.
      const sessionLive = derivePhase(shell.session) !== "disconnected";
      return { shell, agents: foldCached(activities, sessionLive) };
    });
  },
).pipe(Atom.withLabel("exowatt-agent-fleet-sources"));

export function useExowattAgentFleetSources(): ReadonlyArray<ExowattFleetThreadSource> {
  return useAtomValue(exowattAgentFleetSourcesAtom);
}
