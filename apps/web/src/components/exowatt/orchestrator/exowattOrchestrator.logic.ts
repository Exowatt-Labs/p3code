import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ExowattThreadSignal, ScopedThreadRef } from "@t3tools/contracts";

import {
  resolveSidebarThreadStatus,
  type SidebarThreadStatus,
  sortPinnedThreadsForSidebar,
} from "../../Sidebar.logic";

type Shell = EnvironmentThreadShell;

const isOpenTopLevel = (thread: Shell) =>
  thread.deletedAt === null &&
  thread.archivedAt === null &&
  thread.settledOverride !== "settled" &&
  thread.lineage.relationshipToParent !== "subagent";

/**
 * The thread the Orchestrator chats with: the chosen one while it still
 * exists, otherwise the first pinned open thread.
 */
export function resolveOrchestratorThread(
  shells: ReadonlyArray<Shell>,
  chosen: ScopedThreadRef | null,
): Shell | null {
  if (chosen !== null) {
    const match = shells.find(
      (thread) =>
        thread.environmentId === chosen.environmentId &&
        thread.id === chosen.threadId &&
        thread.deletedAt === null,
    );
    if (match) return match;
  }
  const pinned = shells.filter((thread) => thread.pinnedAt !== null && isOpenTopLevel(thread));
  return sortPinnedThreadsForSidebar(pinned)[0] ?? null;
}

/** Threads the user can pick as their orchestrator: open top-level ones, pinned first. */
export function orchestratorCandidates(shells: ReadonlyArray<Shell>): Shell[] {
  const open = shells.filter(isOpenTopLevel);
  const pinned = sortPinnedThreadsForSidebar(open.filter((thread) => thread.pinnedAt !== null));
  const rest = open
    .filter((thread) => thread.pinnedAt === null)
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return [...pinned, ...rest];
}

export interface OrchestratorBoardCard {
  readonly thread: Shell;
  readonly status: SidebarThreadStatus;
  /** Open yellow signals, oldest first: what this thread needs from the user. */
  readonly yellows: ReadonlyArray<ExowattThreadSignal>;
  /** The newest open green or red signal: the thread's latest outcome. */
  readonly final: ExowattThreadSignal | null;
  /** Every open signal the card shows, so acking the card closes them all. */
  readonly signalIds: ReadonlyArray<string>;
}

const rank = (card: OrchestratorBoardCard): number => {
  if (card.yellows.length > 0 || card.status === "input" || card.status === "approval") return 0;
  if (card.final?.lane === "red" || card.status === "failed" || card.status === "limited") return 1;
  if (card.final?.lane === "green") return 2;
  if (card.status === "working") return 3;
  return 4;
};

/**
 * One card per open top-level thread in the orchestrator's environment.
 * Signals a subagent raised roll up to the top-level thread it works for, so
 * the board stays one row per conversation the user owns.
 */
export function buildOrchestratorBoard(input: {
  readonly shells: ReadonlyArray<Shell>;
  readonly signals: ReadonlyArray<ExowattThreadSignal>;
  readonly orchestrator: Pick<Shell, "environmentId" | "id">;
}): OrchestratorBoardCard[] {
  const inEnvironment = input.shells.filter(
    (thread) => thread.environmentId === input.orchestrator.environmentId,
  );
  const byId = new Map(inEnvironment.map((thread) => [thread.id as string, thread]));
  const ownerOf = (threadId: string): string => {
    let current = byId.get(threadId);
    const seen = new Set<string>();
    while (
      current &&
      current.lineage.relationshipToParent === "subagent" &&
      !seen.has(current.id)
    ) {
      seen.add(current.id);
      const parentId: string = current.lineage.parentThreadId ?? current.lineage.rootThreadId;
      const parent = byId.get(parentId);
      if (!parent) return parentId;
      current = parent;
    }
    return current?.id ?? threadId;
  };

  const signalsByOwner = new Map<string, ExowattThreadSignal[]>();
  for (const signal of input.signals) {
    if (signal.lane === "ui") continue;
    const owner = ownerOf(signal.threadId);
    const list = signalsByOwner.get(owner);
    if (list) list.push(signal);
    else signalsByOwner.set(owner, [signal]);
  }

  return inEnvironment
    .filter((thread) => isOpenTopLevel(thread) && thread.id !== input.orchestrator.id)
    .map((thread): OrchestratorBoardCard => {
      const signals = signalsByOwner.get(thread.id) ?? [];
      const outcomes = signals.filter((signal) => signal.lane === "green" || signal.lane === "red");
      return {
        thread,
        status: resolveSidebarThreadStatus(thread),
        yellows: signals.filter((signal) => signal.lane === "yellow"),
        final: outcomes.at(-1) ?? null,
        signalIds: signals.map((signal) => signal.id),
      };
    })
    .toSorted((a, b) => rank(a) - rank(b) || b.thread.updatedAt.localeCompare(a.thread.updatedAt));
}

/** Generated panels (`t3_ui_render`), newest first. */
export function orchestratorPanels(
  signals: ReadonlyArray<ExowattThreadSignal>,
): ExowattThreadSignal[] {
  return signals.filter((signal) => signal.lane === "ui" && signal.ui !== null).toReversed();
}

export type OrchestratorBoardGroupId = "needs" | "errors" | "working" | "done" | "quiet";

export interface OrchestratorBoardGroup {
  readonly id: OrchestratorBoardGroupId;
  readonly cards: ReadonlyArray<OrchestratorBoardCard>;
}

const GROUP_BY_RANK: ReadonlyArray<OrchestratorBoardGroupId> = [
  "needs",
  "errors",
  "done",
  "working",
  "quiet",
];
const GROUP_ORDER: ReadonlyArray<OrchestratorBoardGroupId> = [
  "needs",
  "errors",
  "working",
  "done",
  "quiet",
];

/**
 * The board's sections in reading order (needs you, errors, working, done,
 * quiet), each keeping the board's own order. Empty sections are dropped.
 */
export function groupOrchestratorBoard(
  cards: ReadonlyArray<OrchestratorBoardCard>,
): OrchestratorBoardGroup[] {
  const byGroup = new Map<OrchestratorBoardGroupId, OrchestratorBoardCard[]>();
  for (const card of cards) {
    const id = GROUP_BY_RANK[rank(card)] ?? "quiet";
    const list = byGroup.get(id);
    if (list) list.push(card);
    else byGroup.set(id, [card]);
  }
  return GROUP_ORDER.flatMap((id) => {
    const groupCards = byGroup.get(id);
    return groupCards ? [{ id, cards: groupCards }] : [];
  });
}

/** Keeps the split between 30% and 70% so neither column disappears. */
export function clampSplit(fraction: number): number {
  return Number.isFinite(fraction) ? Math.min(0.7, Math.max(0.3, fraction)) : 0.42;
}
