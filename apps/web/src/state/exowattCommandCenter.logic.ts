/**
 * Exowatt Command Center: pure derivation over already-loaded client state.
 *
 * Every thread is an agent with subagents; there is no orchestrator thread
 * kind. The page focuses one thread (its chat is the center pane) and the
 * rail lists every tracked thread as an agent card — the focused thread
 * first — with its live subagents nested beneath, plus a "needs you" inbox
 * of approvals, questions, and failures across all of them.
 *
 * Relationships between threads (dispatched by / listens to) are not in the
 * data model yet; `relation` on a card is reserved for them and is only ever
 * "focused" today. Nothing here infers relationships from titles.
 *
 * No RPC, no clocks other than the `now` a caller passes in.
 */
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  formatSubagentModelLabel,
  isActiveSubagentStatus,
  type RuntimeSubagent,
} from "@t3tools/client-runtime/state/subagentRuntime";
import type { ProviderApprovalOption, ScopedThreadRef } from "@t3tools/contracts";

import type { ExowattStatusLightState } from "~/components/ExowattIconStatusIndicator";
import type { PendingApproval, PendingUserInput } from "../session-logic";
import {
  fleetDurationMs,
  fleetProjectKey,
  formatHarnessLabel,
  isThreadLive,
  toFleetStatus,
  type ExowattFleetStatus,
  type ExowattFleetThreadSource,
} from "./exowattAgentFleet.logic";

// ── Thread status ────────────────────────────────────────────────────

/**
 * One word per thread. Ordered by how much it wants a human: approval and
 * input are "needs you"; working / listening are in motion; failed is
 * broken; done and idle are resting.
 */
export type ExowattCommandCenterThreadStatus =
  | "approval"
  | "input"
  | "working"
  | "listening"
  | "failed"
  | "done"
  | "idle";

export const EXOWATT_COMMAND_CENTER_STATUS_LABELS: Record<
  ExowattCommandCenterThreadStatus,
  string
> = {
  approval: "Approval",
  input: "Question",
  working: "Working",
  listening: "Listening",
  failed: "Failed",
  done: "Done",
  idle: "Idle",
};

const THREAD_STATUS_RANK: Record<ExowattCommandCenterThreadStatus, number> = {
  approval: 0,
  input: 1,
  failed: 2,
  working: 3,
  listening: 4,
  idle: 5,
  done: 6,
};

/** Same precedence as the sidebar light, plus a done/idle split for resting threads. */
export function resolveCommandCenterThreadStatus(
  shell: Pick<
    EnvironmentThreadShell,
    "hasPendingApprovals" | "hasPendingUserInput" | "session" | "backgroundLiveness" | "latestTurn"
  >,
): ExowattCommandCenterThreadStatus {
  if (shell.hasPendingApprovals) return "approval";
  if (shell.hasPendingUserInput) return "input";
  if (shell.session?.status === "running" || shell.session?.status === "starting") return "working";
  if (shell.session?.status === "error") return "failed";
  if (shell.backgroundLiveness === "working") return "working";
  if (shell.backgroundLiveness === "monitoring") return "listening";
  if (shell.latestTurn?.state === "running") return "working";
  if (shell.latestTurn?.state === "error") return "failed";
  if (shell.latestTurn?.state === "completed") return "done";
  return "idle";
}

export function isNeedsYouStatus(status: ExowattCommandCenterThreadStatus): boolean {
  return status === "approval" || status === "input" || status === "failed";
}

/** Thread status → shared status light. Listening reads as running (it is live). */
export function commandCenterStatusToLight(
  status: ExowattCommandCenterThreadStatus,
): ExowattStatusLightState {
  switch (status) {
    case "working":
    case "listening":
      return "running";
    case "failed":
      return "failed";
    case "done":
      return "completed";
    case "approval":
    case "input":
    case "idle":
      return "idle";
  }
}

// ── Plan progress ────────────────────────────────────────────────────

export interface ExowattCommandCenterProgress {
  /** 0..1, or null when the thread has no plan to measure. */
  readonly fraction: number | null;
  /** "Step 3 of 5 · Wire fleet rows" — null when there is no plan. */
  readonly label: string | null;
}

/**
 * Turns the shell's transient `planProgress` into a bar. A thread without a
 * plan has no bar — a row of full green bars on finished threads is noise,
 * and the status word already says "Done".
 */
export function deriveCommandCenterProgress(
  shell: Pick<EnvironmentThreadShell, "planProgress">,
): ExowattCommandCenterProgress {
  const plan = shell.planProgress;
  if (plan && plan.totalSteps > 0) {
    const completed = Math.min(plan.completedSteps, plan.totalSteps);
    const current = Math.min(completed + 1, plan.totalSteps);
    return {
      fraction: completed / plan.totalSteps,
      label: `Step ${current} of ${plan.totalSteps} · ${plan.step}`,
    };
  }
  return { fraction: null, label: null };
}

// ── Subagents ────────────────────────────────────────────────────────

export function isLunaModel(model: string | null): boolean {
  return model !== null && /luna/i.test(model);
}

/** One line of prose about what a subagent is doing (or did). Never a status word. */
export function subagentDetailText(agent: RuntimeSubagent): string | null {
  const live = isActiveSubagentStatus(agent.status);
  const tool = agent.lastToolName ? `▸ ${agent.lastToolName}` : null;
  const text = live
    ? (agent.progress ?? tool ?? agent.result ?? agent.error)
    : (agent.error ?? agent.result ?? agent.progress ?? tool);
  return text?.split("\n")[0]?.trim() || null;
}

export interface ExowattCommandCenterSubagentRow {
  readonly key: string;
  readonly id: string;
  readonly title: string;
  readonly detail: string | null;
  readonly status: ExowattFleetStatus;
  readonly light: ExowattStatusLightState;
  readonly isLuna: boolean;
  /** "Luna · 14m" — model label and elapsed, already joined. */
  readonly meta: string;
  readonly startedAt: string | null;
  readonly durationMs: number | null;
}

/**
 * A workflow coordinator with member rows is a container, not work of its
 * own; the members carry the status, so the container is not listed.
 */
function isContainerWorkflow(agent: RuntimeSubagent, agents: ReadonlyArray<RuntimeSubagent>) {
  return agent.kind === "workflow" && agents.some((other) => other.parentAgentId === agent.id);
}

function subagentLight(status: ExowattFleetStatus): ExowattStatusLightState {
  switch (status) {
    case "running":
      return "running";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    case "waiting":
    case "idle":
      return "idle";
  }
}

/** "42s", "3m", "1h 12m", "2d" — coarse, for metadata columns. */
export function formatCompactDuration(durationMs: number): string {
  const seconds = Math.max(0, Math.floor(durationMs / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d`;
}

function subagentMeta(
  agent: RuntimeSubagent,
  durationMs: number | null,
  status: ExowattFleetStatus,
) {
  const model = isLunaModel(agent.model)
    ? "Luna"
    : formatSubagentModelLabel(agent.model, agent.effort);
  const time =
    status === "completed" || status === "cancelled"
      ? "done"
      : durationMs === null
        ? null
        : formatCompactDuration(durationMs);
  return [model, time].filter((part): part is string => Boolean(part)).join(" · ");
}

export function buildCommandCenterSubagentRows(
  threadKey: string,
  agents: ReadonlyArray<RuntimeSubagent>,
  now: number,
): ReadonlyArray<ExowattCommandCenterSubagentRow> {
  const rows: ExowattCommandCenterSubagentRow[] = [];
  for (const agent of agents) {
    if (isContainerWorkflow(agent, agents)) continue;
    const status = toFleetStatus(agent.status);
    const durationMs = fleetDurationMs(agent, now);
    rows.push({
      key: `${threadKey}:${agent.id}`,
      id: agent.id,
      title: agent.title,
      detail: subagentDetailText(agent),
      status,
      light: subagentLight(status),
      isLuna: isLunaModel(agent.model),
      meta: subagentMeta(agent, durationMs, status),
      startedAt: agent.startedAt,
      durationMs,
    });
  }
  return rows;
}

export function isSubagentRowLive(row: ExowattCommandCenterSubagentRow): boolean {
  return row.status === "running" || row.status === "waiting";
}

// ── Agent cards ──────────────────────────────────────────────────────

export type ExowattCommandCenterRelation = "focused";

export interface ExowattCommandCenterAgentCard {
  readonly key: string;
  readonly threadRef: ScopedThreadRef;
  readonly title: string;
  readonly projectKey: string;
  readonly projectTitle: string;
  readonly harnessLabel: string;
  readonly status: ExowattCommandCenterThreadStatus;
  readonly statusLabel: string;
  readonly progress: ExowattCommandCenterProgress;
  /** Live subagents, listed as rows. */
  readonly liveSubagents: ReadonlyArray<ExowattCommandCenterSubagentRow>;
  /** Settled subagents, collapsed to one muted line ("thread-spawner, pr-triage · done"). */
  readonly settledSubagents: ReadonlyArray<ExowattCommandCenterSubagentRow>;
  readonly relation: ExowattCommandCenterRelation | null;
  readonly lastActivityAt: string;
}

export function threadKey(ref: ScopedThreadRef): string {
  return `${ref.environmentId}:${ref.threadId}`;
}

export function sameThread(a: ScopedThreadRef | null, b: ScopedThreadRef | null): boolean {
  return (
    a !== null && b !== null && a.environmentId === b.environmentId && a.threadId === b.threadId
  );
}

export interface ExowattCommandCenterThreadSource extends ExowattFleetThreadSource {
  readonly pendingApprovals: ReadonlyArray<PendingApproval>;
  readonly pendingUserInputs: ReadonlyArray<PendingUserInput>;
}

export function buildCommandCenterAgentCards(input: {
  readonly sources: ReadonlyArray<ExowattFleetThreadSource>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly focused: ScopedThreadRef | null;
  readonly now: number;
}): ReadonlyArray<ExowattCommandCenterAgentCard> {
  const projectTitles = new Map<string, string>();
  for (const project of input.projects) {
    projectTitles.set(fleetProjectKey(project.environmentId, project.id), project.title);
  }
  const cards: ExowattCommandCenterAgentCard[] = [];
  for (const { shell, agents } of input.sources) {
    const threadRef: ScopedThreadRef = { environmentId: shell.environmentId, threadId: shell.id };
    const key = threadKey(threadRef);
    const projectKey = fleetProjectKey(shell.environmentId, shell.projectId);
    const status = resolveCommandCenterThreadStatus(shell);
    const rows = buildCommandCenterSubagentRows(key, agents, input.now);
    const lastActivityAt = rows.reduce(
      (latest, row) => (row.startedAt && row.startedAt > latest ? row.startedAt : latest),
      shell.updatedAt,
    );
    cards.push({
      key,
      threadRef,
      title: shell.title,
      projectKey,
      projectTitle: projectTitles.get(projectKey) ?? "Unknown project",
      harnessLabel: formatHarnessLabel(shell.modelSelection.instanceId),
      status,
      statusLabel: EXOWATT_COMMAND_CENTER_STATUS_LABELS[status],
      progress: deriveCommandCenterProgress(shell),
      liveSubagents: rows.filter(isSubagentRowLive),
      settledSubagents: rows.filter((row) => !isSubagentRowLive(row)),
      relation: sameThread(input.focused, threadRef) ? "focused" : null,
      lastActivityAt,
    });
  }
  return sortCommandCenterAgentCards(cards);
}

/** Focused first; then whatever needs a human; then live; then resting, newest first. */
export function sortCommandCenterAgentCards(
  cards: ReadonlyArray<ExowattCommandCenterAgentCard>,
): ReadonlyArray<ExowattCommandCenterAgentCard> {
  return cards.slice().sort((a, b) => {
    const focusDelta = Number(b.relation === "focused") - Number(a.relation === "focused");
    if (focusDelta !== 0) return focusDelta;
    const rankDelta = THREAD_STATUS_RANK[a.status] - THREAD_STATUS_RANK[b.status];
    if (rankDelta !== 0) return rankDelta;
    return b.lastActivityAt.localeCompare(a.lastActivityAt) || a.key.localeCompare(b.key);
  });
}

// ── Needs-you inbox ──────────────────────────────────────────────────

export type ExowattCommandCenterInboxKind = "approval" | "question" | "failed";

export interface ExowattCommandCenterInboxItem {
  readonly key: string;
  readonly kind: ExowattCommandCenterInboxKind;
  readonly threadRef: ScopedThreadRef;
  readonly threadTitle: string;
  /** What the thread wants: the command, the first question, or the error. */
  readonly detail: string;
  readonly createdAt: string;
  readonly ageMs: number;
  readonly approval: PendingApproval | null;
  readonly userInput: PendingUserInput | null;
}

const DEFAULT_COMMAND_CENTER_APPROVAL_OPTIONS = [
  { decision: "accept", label: "Allow" },
  { decision: "decline", label: "Deny" },
] satisfies ReadonlyArray<ProviderApprovalOption>;

/** Keep provider-specific choices when present; otherwise offer the safe common pair. */
export function commandCenterApprovalOptions(
  item: ExowattCommandCenterInboxItem,
): ReadonlyArray<ProviderApprovalOption> {
  if (item.kind !== "approval" || item.approval === null) return [];
  return item.approval.options?.length
    ? item.approval.options
    : DEFAULT_COMMAND_CENTER_APPROVAL_OPTIONS;
}

export interface ExowattCommandCenterInlineQuestion {
  readonly questionId: string;
  readonly options: PendingUserInput["questions"][number]["options"];
}

/**
 * A single-select, one-question prompt is safe to answer in one click.
 * Multi-question and multi-select prompts stay in the full thread composer.
 */
export function commandCenterInlineQuestion(
  item: ExowattCommandCenterInboxItem,
): ExowattCommandCenterInlineQuestion | null {
  if (item.kind !== "question" || item.userInput?.questions.length !== 1) return null;
  const question = item.userInput.questions[0];
  if (!question || question.multiSelect || question.options.length === 0) return null;
  return { questionId: question.id, options: question.options };
}

const INBOX_KIND_RANK: Record<ExowattCommandCenterInboxKind, number> = {
  approval: 0,
  question: 1,
  failed: 2,
};

function ageMs(iso: string, now: number): number {
  const ts = Date.parse(iso);
  return Number.isNaN(ts) ? 0 : Math.max(0, now - ts);
}

function approvalDetail(approval: PendingApproval): string {
  const detail = approval.detail?.split("\n")[0]?.trim();
  if (detail) return detail;
  return approval.appName ? `${approval.appName} · ${approval.requestKind}` : approval.requestKind;
}

function userInputDetail(input: PendingUserInput): string {
  const first = input.questions[0];
  const text = first?.question?.trim() || first?.header?.trim();
  return text || "Asking a question";
}

/**
 * Every approval, question, and failed session across the tracked threads.
 * Approvals first, then questions, then failures; oldest-waiting first inside
 * each group so the thing that has waited longest is at the top.
 */
export function buildCommandCenterInbox(input: {
  readonly sources: ReadonlyArray<ExowattCommandCenterThreadSource>;
  readonly now: number;
}): ReadonlyArray<ExowattCommandCenterInboxItem> {
  const items: ExowattCommandCenterInboxItem[] = [];
  for (const source of input.sources) {
    const { shell } = source;
    const threadRef: ScopedThreadRef = { environmentId: shell.environmentId, threadId: shell.id };
    const key = threadKey(threadRef);
    for (const approval of source.pendingApprovals) {
      items.push({
        key: `${key}:approval:${approval.requestId}`,
        kind: "approval",
        threadRef,
        threadTitle: shell.title,
        detail: approvalDetail(approval),
        createdAt: approval.createdAt,
        ageMs: ageMs(approval.createdAt, input.now),
        approval,
        userInput: null,
      });
    }
    for (const userInput of source.pendingUserInputs) {
      items.push({
        key: `${key}:question:${userInput.requestId}`,
        kind: "question",
        threadRef,
        threadTitle: shell.title,
        detail: userInputDetail(userInput),
        createdAt: userInput.createdAt,
        ageMs: ageMs(userInput.createdAt, input.now),
        approval: null,
        userInput,
      });
    }
    if (shell.session?.status === "error") {
      items.push({
        key: `${key}:failed:${shell.session.updatedAt}`,
        kind: "failed",
        threadRef,
        threadTitle: shell.title,
        detail: shell.session.lastError?.split("\n")[0]?.trim() || "Session failed",
        createdAt: shell.session.updatedAt,
        ageMs: ageMs(shell.session.updatedAt, input.now),
        approval: null,
        userInput: null,
      });
    }
  }
  return items.sort((a, b) => {
    const rankDelta = INBOX_KIND_RANK[a.kind] - INBOX_KIND_RANK[b.kind];
    if (rankDelta !== 0) return rankDelta;
    return a.createdAt.localeCompare(b.createdAt) || a.key.localeCompare(b.key);
  });
}

/** "just now", "2m", "31m", "1h", "3d" — for the age column. */
export function formatAge(ms: number): string {
  if (ms < 60_000) return "just now";
  return formatCompactDuration(ms);
}

// ── Pulse ────────────────────────────────────────────────────────────

export interface ExowattCommandCenterPulse {
  readonly needsYou: number;
  readonly working: number;
  readonly listening: number;
  readonly done: number;
  readonly failed: number;
}

/** Thread-level counts for the one-line pulse above the inbox. */
export function summarizeCommandCenter(
  cards: ReadonlyArray<ExowattCommandCenterAgentCard>,
  inbox: ReadonlyArray<ExowattCommandCenterInboxItem>,
): ExowattCommandCenterPulse {
  let working = 0;
  let listening = 0;
  let done = 0;
  let failed = 0;
  for (const card of cards) {
    if (card.status === "working") working += 1;
    else if (card.status === "listening") listening += 1;
    else if (card.status === "done") done += 1;
    else if (card.status === "failed") failed += 1;
  }
  return { needsYou: inbox.length, working, listening, done, failed };
}

// ── Focus ────────────────────────────────────────────────────────────

/**
 * Which thread the page opens on when nothing was chosen: the live thread
 * with the most live subagents (the one most likely to be coordinating),
 * then the most recently updated live thread, then the most recent thread.
 */
export function selectDefaultFocusedThread(
  sources: ReadonlyArray<ExowattFleetThreadSource>,
): ScopedThreadRef | null {
  let best: { source: ExowattFleetThreadSource; live: boolean; liveAgents: number } | null = null;
  for (const source of sources) {
    const live = isThreadLive(source.shell);
    const liveAgents = source.agents.filter((agent) => isActiveSubagentStatus(agent.status)).length;
    if (
      best === null ||
      Number(live) > Number(best.live) ||
      (live === best.live && liveAgents > best.liveAgents) ||
      (live === best.live &&
        liveAgents === best.liveAgents &&
        source.shell.updatedAt > best.source.shell.updatedAt)
    ) {
      best = { source, live, liveAgents };
    }
  }
  return best
    ? { environmentId: best.source.shell.environmentId, threadId: best.source.shell.id }
    : null;
}
