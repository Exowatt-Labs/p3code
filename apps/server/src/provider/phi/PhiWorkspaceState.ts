/**
 * Exowatt: Phi workspace-state contract v1, the P3 sink.
 *
 * Source of truth: https://dev-tools.docs.exowatt.com/proposals/workspace-state-contract/
 *
 * At `agent_settled` Phi appends one custom session entry of type
 * `workspace-state` describing how the turn ended. RPC mode forwards the
 * append as `{ type: "entry_appended", entry: { type: "custom", customType,
 * data } }`, and the hook that writes it is awaited before `agent_settled`, so
 * the record reaches P3 while the turn is still open. Settled records are
 * stored as turn items; `awaiting-human` also becomes a pending question.
 *
 * Older Phi builds emit nothing, so a missing or malformed record is `undefined`.
 */
import { piRecordField, piRecordString } from "../../orchestration-v2/Adapters/PiRpc.ts";

export const PHI_WORKSPACE_STATE_ENTRY = "workspace-state";

const PHI_WORKSPACE_END_STATES = [
  "complete",
  "awaiting-human",
  "mid-work",
  "blocked-approval",
] as const;
export type PhiWorkspaceEndState = (typeof PHI_WORKSPACE_END_STATES)[number];

export interface PhiWorkspaceStateRecord {
  readonly endState: PhiWorkspaceEndState;
  /** Contract `question`: the exact decision requested; present iff `awaiting-human`. */
  readonly question: string | undefined;
  readonly openItems: ReadonlyArray<string>;
  readonly feadsEpic: string | undefined;
}

/** Reads a `workspace-state` record out of an `entry_appended` event, ignoring other entries. */
export function phiWorkspaceStateFromEntryAppended(
  record: unknown,
): PhiWorkspaceStateRecord | undefined {
  const entry = piRecordField(record, "entry");
  if (piRecordString(entry, "type") !== "custom") return undefined;
  if (piRecordString(entry, "customType") !== PHI_WORKSPACE_STATE_ENTRY) return undefined;
  const data = piRecordField(entry, "data");
  const endState = piRecordString(data, "end_state");
  if (endState === undefined || !isEndState(endState)) return undefined;
  const question = piRecordString(data, "question")?.trim();
  const rawOpenItems = piRecordField(data, "open_items");
  const openItems = Array.isArray(rawOpenItems)
    ? rawOpenItems.flatMap((item) => (typeof item === "string" && item.trim() ? [item.trim()] : []))
    : [];
  const feadsEpic = piRecordString(piRecordField(data, "feads"), "epic")?.trim();
  return {
    endState,
    question: question && question.length > 0 ? question : undefined,
    openItems,
    feadsEpic: feadsEpic || undefined,
  };
}

function isEndState(value: string): value is PhiWorkspaceEndState {
  return (PHI_WORKSPACE_END_STATES as ReadonlyArray<string>).includes(value);
}

/**
 * Prompt text for the pending question. The contract requires `question` for
 * `awaiting-human`, but Phi's heuristic classifier may record the state
 * without one, and the question panel needs a non-empty prompt.
 */
export function phiWorkspaceStateQuestion(record: PhiWorkspaceStateRecord): string {
  return record.question ?? "Phi is waiting on your decision.";
}
