/**
 * /agents › Agentwatch: pure derivation from the feads status + agentwatch
 * snapshot into what the panel draws. No clocks other than the `now` a caller
 * passes in, no RPC, so the lane/footer/empty-state rules are unit-tested and
 * the component stays a renderer.
 */
import {
  exowattFeadsIssueUrl,
  type ExowattFeadsActorKind,
  type ExowattFeadsAgentwatchAgent,
  type ExowattFeadsAgentwatchSnapshot,
  type ExowattFeadsStatus,
} from "@t3tools/contracts";

import type { ExowattStatusLightState } from "~/components/ExowattIconStatusIndicator";

/** Seen within this window → the status light pulses (the actor is working now). */
export const EXOWATT_AGENTWATCH_LIVE_WINDOW_MS = 2 * 60_000;
/** Seen within this window, or holding beads, → gets a lane rather than the idle footer. */
export const EXOWATT_AGENTWATCH_ACTIVE_WINDOW_MS = 30 * 60_000;

export type ExowattAgentwatchState =
  /** No feads token on this server: point at Settings › Integrations. */
  | "unconfigured"
  /** feads answered 404 for /api/agentwatch: the door is not open for agents yet. */
  | "unavailable"
  /** Configured, door open (as far as we know), no data yet. */
  | "waiting"
  | "ready";

export interface ExowattAgentwatchBead {
  readonly id: string;
  readonly boardId: string;
  readonly title: string;
  readonly status: string;
  /** `board-id · title`, the row text. */
  readonly label: string;
  /** Dashboard deep link, opened in the system browser. */
  readonly url: string;
}

export interface ExowattAgentwatchLane {
  readonly actor: string;
  readonly displayName: string;
  readonly kind: ExowattFeadsActorKind;
  readonly light: ExowattStatusLightState;
  readonly lastSeen: number | null;
  readonly lastSeenLabel: string | null;
  readonly flare: string | null;
  readonly beads: ReadonlyArray<ExowattAgentwatchBead>;
  /** "main + 3 subagents" / "2 sessions · 5 subagents"; null with no runtime sessions. */
  readonly sessionsLabel: string | null;
}

export interface ExowattAgentwatchStats {
  readonly activeAgents: number;
  readonly activeIssues: number;
  readonly sharedDiscussions: number;
}

export interface ExowattAgentwatchView {
  readonly state: ExowattAgentwatchState;
  readonly lanes: ReadonlyArray<ExowattAgentwatchLane>;
  /** Registered actors with nothing going on, folded into one footer line. */
  readonly idleRegistered: number;
  /** Seen-but-unregistered idle actors; mentioned in the footer only when non-zero. */
  readonly idleUnregistered: number;
  readonly stats: ExowattAgentwatchStats | null;
  /** "updated 12s ago" style label for the snapshot; null before the first. */
  readonly freshnessLabel: string | null;
  /** Last fetch error while data is shown (stale) or awaited; null when healthy. */
  readonly error: string | null;
}

export function formatAgentwatchRelative(timestampMs: number | null, now: number): string | null {
  if (timestampMs === null || !Number.isFinite(timestampMs)) return null;
  const delta = Math.max(0, now - timestampMs);
  if (delta < 45_000) return "just now";
  if (delta < 3_600_000) return `${Math.max(1, Math.round(delta / 60_000))}m ago`;
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)}h ago`;
  return `${Math.floor(delta / 86_400_000)}d ago`;
}

/** The most recent moment we know the actor did anything. */
export function agentLastActivity(agent: ExowattFeadsAgentwatchAgent): number | null {
  const candidates = [
    agent.latestActivity,
    agent.lastSeen,
    ...agent.runtimeSessions.map((session) => session.lastSeen),
  ].filter((value): value is number => value !== null && Number.isFinite(value));
  return candidates.length === 0 ? null : Math.max(...candidates);
}

export function isAgentActive(agent: ExowattFeadsAgentwatchAgent, now: number): boolean {
  if (agent.issues.length > 0 || agent.itemCount > 0) return true;
  const last = agentLastActivity(agent);
  if (last !== null && now - last <= EXOWATT_AGENTWATCH_ACTIVE_WINDOW_MS) return true;
  return agent.runtimeSessions.some(
    (session) =>
      session.lastSeen !== null && now - session.lastSeen <= EXOWATT_AGENTWATCH_ACTIVE_WINDOW_MS,
  );
}

export function agentLight(
  agent: ExowattFeadsAgentwatchAgent,
  now: number,
): ExowattStatusLightState {
  const last = agentLastActivity(agent);
  return last !== null && now - last <= EXOWATT_AGENTWATCH_LIVE_WINDOW_MS ? "running" : "idle";
}

export function formatSessionsLabel(agent: ExowattFeadsAgentwatchAgent): string | null {
  const sessions = agent.runtimeSessions;
  if (sessions.length === 0) return null;
  const subagents = sessions.reduce((total, session) => total + session.subagentCount, 0);
  const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
  if (sessions.length === 1) {
    return subagents === 0 ? "main" : `main + ${plural(subagents, "subagent")}`;
  }
  return `${plural(sessions.length, "session")} · ${plural(subagents, "subagent")}`;
}

export function buildAgentwatchLane(
  agent: ExowattFeadsAgentwatchAgent,
  now: number,
  baseUrl: string,
): ExowattAgentwatchLane {
  const lastSeen = agentLastActivity(agent);
  return {
    actor: agent.actor,
    displayName: agent.displayName.trim() || agent.actor,
    kind: agent.kind,
    light: agentLight(agent, now),
    lastSeen,
    lastSeenLabel: formatAgentwatchRelative(lastSeen, now),
    flare: agent.flare?.trim() || null,
    beads: agent.issues.map((issue) => ({
      id: issue.id,
      boardId: issue.boardId,
      title: issue.title,
      status: issue.status,
      label: issue.boardId ? `${issue.boardId} · ${issue.title}` : issue.title,
      url: exowattFeadsIssueUrl(baseUrl, issue.id),
    })),
    sessionsLabel: formatSessionsLabel(agent),
  };
}

/** Most recently active first; ties by name so the order is stable between polls. */
export function sortAgentwatchLanes(
  lanes: ReadonlyArray<ExowattAgentwatchLane>,
): ReadonlyArray<ExowattAgentwatchLane> {
  return lanes.slice().sort((a, b) => {
    const delta =
      (b.lastSeen ?? Number.NEGATIVE_INFINITY) - (a.lastSeen ?? Number.NEGATIVE_INFINITY);
    if (delta !== 0) return delta;
    return a.displayName.localeCompare(b.displayName) || a.actor.localeCompare(b.actor);
  });
}

export function formatIdleFooter(view: {
  readonly idleRegistered: number;
  readonly idleUnregistered: number;
}): string | null {
  const parts: string[] = [];
  if (view.idleRegistered > 0) {
    parts.push(`${view.idleRegistered} more registered, idle`);
  }
  if (view.idleUnregistered > 0) {
    parts.push(`${view.idleUnregistered} unregistered`);
  }
  return parts.length === 0 ? null : parts.join(" · ");
}

export function buildAgentwatchView(input: {
  readonly status: ExowattFeadsStatus | null;
  readonly snapshot: ExowattFeadsAgentwatchSnapshot | null;
  readonly now: number;
}): ExowattAgentwatchView {
  const { status, snapshot, now } = input;
  const empty = {
    lanes: [],
    idleRegistered: 0,
    idleUnregistered: 0,
    stats: null,
    freshnessLabel: null,
  } as const;

  if (status === null || !status.configured) {
    return { ...empty, state: "unconfigured", error: null };
  }
  if (snapshot !== null && !snapshot.available) {
    return { ...empty, state: "unavailable", error: null };
  }
  if (snapshot === null || snapshot.data === null) {
    return { ...empty, state: "waiting", error: snapshot?.error ?? status.lastError };
  }

  const data = snapshot.data;
  const lanes: ExowattAgentwatchLane[] = [];
  let idleRegistered = 0;
  let idleUnregistered = 0;
  for (const agent of data.agents) {
    if (isAgentActive(agent, now)) {
      lanes.push(buildAgentwatchLane(agent, now, status.baseUrl));
    } else if (agent.registered) {
      idleRegistered += 1;
    } else {
      idleUnregistered += 1;
    }
  }

  const fetchedAtMs = snapshot.fetchedAt === null ? Number.NaN : Date.parse(snapshot.fetchedAt);
  const freshness = formatAgentwatchRelative(
    data.generatedAt ?? (Number.isNaN(fetchedAtMs) ? null : fetchedAtMs),
    now,
  );

  return {
    state: "ready",
    lanes: sortAgentwatchLanes(lanes),
    idleRegistered,
    idleUnregistered,
    stats: {
      activeAgents: data.stats.activeAgents,
      activeIssues: data.stats.activeIssues,
      sharedDiscussions: data.stats.sharedDiscussions,
    },
    freshnessLabel: freshness === null ? null : `updated ${freshness}`,
    error: snapshot.error,
  };
}
