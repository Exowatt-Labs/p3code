/**
 * Exowatt Threads: the relay's work log, read off its own activities.
 *
 * The server leaves one `command-center.*` activity on the relay thread for
 * each thing it did to another thread (see `EXOWATT_THREADS_ACTIVITY_KINDS`
 * in contracts). This module decodes those rows for the dashed notes the
 * relay's chat shows. Pure; no RPC.
 */
import {
  ThreadsWorkLogPayload,
  EXOWATT_THREADS_ACTIVITY_KINDS,
  type ExowattThreadsActivityKind,
  type OrchestrationThreadActivity,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export interface ExowattThreadsWorkLogEntry {
  readonly id: string;
  readonly kind: ExowattThreadsActivityKind;
  readonly summary: string;
  readonly tone: "info" | "error";
  readonly payload: ThreadsWorkLogPayload;
  readonly createdAt: string;
}

const WORK_LOG_KINDS: ReadonlySet<string> = new Set(Object.values(EXOWATT_THREADS_ACTIVITY_KINDS));

const decodePayload = Schema.decodeUnknownOption(ThreadsWorkLogPayload);

export function isThreadsWorkLogKind(kind: string): kind is ExowattThreadsActivityKind {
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
export function deriveThreadsWorkLog(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
): ReadonlyArray<ExowattThreadsWorkLogEntry> {
  const entries: ExowattThreadsWorkLogEntry[] = [];
  for (const activity of [...activities].sort(activityOrder)) {
    if (!isThreadsWorkLogKind(activity.kind)) continue;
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
