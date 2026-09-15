/**
 * Exowatt Threads: the quiet one-line notes in a relay's chat.
 *
 * Two sources, both server-written activities on this thread:
 * - the relay's own work log (`command-center.*`): dispatched, forwarded,
 *   answered, listening, and how each listener let go;
 * - the supervisor's interventions (`supervision.resume|restart|hold`),
 *   which the supervisor writes on both the thread it acted on and the
 *   relay that asked for supervision.
 *
 * Listener re-attaches are folded away: a listener that times out and
 * re-attaches is still one listener, so the chat shows "Listening to X" once
 * and then how it ended. Nothing here narrates progress.
 */
import type { OrchestrationThreadActivity } from "@t3tools/contracts";

import {
  deriveThreadsWorkLog,
  type ExowattThreadsWorkLogEntry,
} from "./exowattThreadsWorkLog.logic";

export type ExowattThreadsNoteKind = "work" | "supervision";

export interface ExowattThreadsNote {
  readonly id: string;
  readonly kind: ExowattThreadsNoteKind;
  readonly text: string;
  readonly tone: "info" | "error";
  readonly createdAt: string;
}

const SUPERVISION_KINDS: ReadonlySet<string> = new Set([
  "supervision.resume",
  "supervision.restart",
  "supervision.hold",
]);

function workLogNotes(
  workLog: ReadonlyArray<ExowattThreadsWorkLogEntry>,
): ReadonlyArray<ExowattThreadsNote> {
  const notes: ExowattThreadsNote[] = [];
  // Targets a listener is logically attached to; a timeout keeps it attached.
  const attached = new Set<string>();
  for (const entry of workLog) {
    const target = entry.payload.targetThreadId;
    if (entry.kind === "command-center.listen.started") {
      if (attached.has(target)) continue;
      attached.add(target);
    } else if (entry.kind === "command-center.listen.ended") {
      if (entry.payload.outcome === "timeout") continue;
      attached.delete(target);
    }
    notes.push({
      id: `threads-note:${entry.id}`,
      kind: "work",
      text: entry.summary,
      tone: entry.tone,
      createdAt: entry.createdAt,
    });
  }
  return notes;
}

export function deriveExowattThreadsNotes(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
): ReadonlyArray<ExowattThreadsNote> {
  const notes: ExowattThreadsNote[] = [...workLogNotes(deriveThreadsWorkLog(activities))];
  for (const activity of activities) {
    if (!SUPERVISION_KINDS.has(activity.kind)) continue;
    notes.push({
      id: `threads-note:${activity.id}`,
      kind: "supervision",
      text: activity.summary,
      tone: activity.tone === "error" ? "error" : "info",
      createdAt: activity.createdAt,
    });
  }
  return notes.sort(
    (left, right) =>
      left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
  );
}
