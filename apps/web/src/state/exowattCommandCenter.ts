/**
 * Exowatt Command Center: the fleet sources plus each thread's open
 * approvals and questions and its relay work log, so the rail can show what
 * is waiting on a human and who is watching whom without another
 * subscription. Reads the same activities atom the chat view and the fleet
 * already read; the pending derivations only run for threads whose shell
 * says something is pending.
 */
import { useAtomValue } from "@effect/atom-react";
import type { OrchestrationThreadActivity } from "@t3tools/contracts";
import { Atom } from "effect/unstable/reactivity";

import {
  derivePendingApprovals,
  derivePendingUserInputs,
  type PendingApproval,
  type PendingUserInput,
} from "../session-logic";
import { exowattAgentFleetSourcesAtom } from "./exowattAgentFleet";
import type { ExowattCommandCenterThreadSource } from "./exowattCommandCenter.logic";
import {
  deriveCommandCenterWorkLog,
  type ExowattCommandCenterWorkLogEntry,
} from "./exowattCommandCenterWorkLog.logic";
import { environmentThreadDetails } from "./threads";

const NO_APPROVALS: ReadonlyArray<PendingApproval> = Object.freeze([]);
const NO_USER_INPUTS: ReadonlyArray<PendingUserInput> = Object.freeze([]);
const NO_WORK_LOG: ReadonlyArray<ExowattCommandCenterWorkLogEntry> = Object.freeze([]);

const approvalsCache = new WeakMap<
  ReadonlyArray<OrchestrationThreadActivity>,
  ReadonlyArray<PendingApproval>
>();
const userInputsCache = new WeakMap<
  ReadonlyArray<OrchestrationThreadActivity>,
  ReadonlyArray<PendingUserInput>
>();

function approvalsCached(activities: ReadonlyArray<OrchestrationThreadActivity>) {
  const cached = approvalsCache.get(activities);
  if (cached) return cached;
  const derived = derivePendingApprovals(activities);
  approvalsCache.set(activities, derived);
  return derived;
}

function userInputsCached(activities: ReadonlyArray<OrchestrationThreadActivity>) {
  const cached = userInputsCache.get(activities);
  if (cached) return cached;
  const derived = derivePendingUserInputs(activities);
  userInputsCache.set(activities, derived);
  return derived;
}

const workLogCache = new WeakMap<
  ReadonlyArray<OrchestrationThreadActivity>,
  ReadonlyArray<ExowattCommandCenterWorkLogEntry>
>();

function workLogCached(activities: ReadonlyArray<OrchestrationThreadActivity>) {
  if (activities.length === 0) return NO_WORK_LOG;
  const cached = workLogCache.get(activities);
  if (cached) return cached;
  const derived = deriveCommandCenterWorkLog(activities);
  workLogCache.set(activities, derived);
  return derived;
}

export const exowattCommandCenterSourcesAtom = Atom.make(
  (get): ReadonlyArray<ExowattCommandCenterThreadSource> => {
    const sources = get(exowattAgentFleetSourcesAtom);
    return sources.map((source) => {
      const { shell } = source;
      // The fleet already subscribed to these activities for the subagent
      // fold; reading them again is a cache hit, not another RPC.
      const activities = get(
        environmentThreadDetails.activitiesAtom({
          environmentId: shell.environmentId,
          threadId: shell.id,
        }),
      );
      return {
        ...source,
        workLog: workLogCached(activities),
        pendingApprovals: shell.hasPendingApprovals ? approvalsCached(activities) : NO_APPROVALS,
        pendingUserInputs: shell.hasPendingUserInput
          ? userInputsCached(activities)
          : NO_USER_INPUTS,
      };
    });
  },
).pipe(Atom.withLabel("exowatt-command-center-sources"));

export function useExowattCommandCenterSources(): ReadonlyArray<ExowattCommandCenterThreadSource> {
  return useAtomValue(exowattCommandCenterSourcesAtom);
}
