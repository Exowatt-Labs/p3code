/**
 * Exowatt Command Center: the relay's work log, read off its own activities.
 *
 * The server leaves one `command-center.*` activity on the relay thread for
 * each thing it did to another thread (see `EXOWATT_COMMAND_CENTER_ACTIVITY_KINDS`
 * in contracts). This module decodes those rows and answers the two questions
 * the rail asks about them: which threads is this relay listening to right
 * now, and when did it last forward something to each. Pure; no RPC.
 */
import {
  CommandCenterWorkLogPayload,
  EXOWATT_COMMAND_CENTER_ACTIVITY_KINDS,
  type ExowattCommandCenterActivityKind,
  type OrchestrationThreadActivity,
  type ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export interface ExowattCommandCenterWorkLogEntry {
  readonly id: string;
  readonly kind: ExowattCommandCenterActivityKind;
  readonly summary: string;
  readonly tone: "info" | "error";
  readonly payload: CommandCenterWorkLogPayload;
  readonly createdAt: string;
}

const WORK_LOG_KINDS: ReadonlySet<string> = new Set(
  Object.values(EXOWATT_COMMAND_CENTER_ACTIVITY_KINDS),
);

const decodePayload = Schema.decodeUnknownOption(CommandCenterWorkLogPayload);

export function isCommandCenterWorkLogKind(kind: string): kind is ExowattCommandCenterActivityKind {
  return WORK_LOG_KINDS.has(kind);
}

function activityOrder(
  left: OrchestrationThreadActivity,
  right: OrchestrationThreadActivity,
): number {
  if (
    left.sequence !== undefined &&
    right.sequence !== undefined &&
    left.sequence !== right.sequence
  ) {
    return left.sequence - right.sequence;
  }
  return left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id);
}

/** The relay's work log in the order it happened. Rows that fail to decode are dropped. */
export function deriveCommandCenterWorkLog(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
): ReadonlyArray<ExowattCommandCenterWorkLogEntry> {
  const entries: ExowattCommandCenterWorkLogEntry[] = [];
  for (const activity of [...activities].sort(activityOrder)) {
    if (!isCommandCenterWorkLogKind(activity.kind)) continue;
    const payload = decodePayload(activity.payload);
    if (payload._tag === "None") continue;
    entries.push({
      id: activity.id,
      kind: activity.kind,
      summary: activity.summary,
      tone: activity.tone === "error" ? "error" : "info",
      payload: payload.value,
      createdAt: activity.createdAt,
    });
  }
  return entries;
}

export interface ExowattCommandCenterOpenListen {
  readonly targetThreadId: ThreadId;
  readonly listenId: string;
  readonly since: string;
}

/**
 * Listeners still attached: a `listen.started` with no matching `listen.ended`.
 * One per target thread (the latest), since a relay re-attaches after each
 * timeout and only the newest listener is the live one.
 */
export function selectOpenListens(
  workLog: ReadonlyArray<ExowattCommandCenterWorkLogEntry>,
): ReadonlyArray<ExowattCommandCenterOpenListen> {
  const open = new Map<string, ExowattCommandCenterOpenListen>();
  for (const entry of workLog) {
    const listenId = entry.payload.listenId;
    if (listenId === undefined) continue;
    if (entry.kind === "command-center.listen.started") {
      open.set(listenId, {
        targetThreadId: entry.payload.targetThreadId,
        listenId,
        since: entry.createdAt,
      });
    } else if (entry.kind === "command-center.listen.ended") {
      open.delete(listenId);
    }
  }
  const byTarget = new Map<ThreadId, ExowattCommandCenterOpenListen>();
  for (const listen of open.values()) {
    const existing = byTarget.get(listen.targetThreadId);
    if (existing === undefined || existing.since < listen.since) {
      byTarget.set(listen.targetThreadId, listen);
    }
  }
  return [...byTarget.values()];
}

/** When the relay last forwarded a message to each thread. */
export function selectLastForwardedAt(
  workLog: ReadonlyArray<ExowattCommandCenterWorkLogEntry>,
): ReadonlyMap<ThreadId, string> {
  const last = new Map<ThreadId, string>();
  for (const entry of workLog) {
    if (entry.kind !== "command-center.forwarded") continue;
    const previous = last.get(entry.payload.targetThreadId);
    if (previous === undefined || previous < entry.createdAt) {
      last.set(entry.payload.targetThreadId, entry.createdAt);
    }
  }
  return last;
}
