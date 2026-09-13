/**
 * Phi workspace-state contract v1 — the P3 sink.
 *
 * Source of truth: https://dev-tools.docs.exowatt.com/proposals/workspace-state-contract/
 *
 * At `agent_settled` Phi appends one custom session entry of type
 * `workspace-state` describing how the turn ended. Phi's RPC mode forwards the
 * append as `{ type: "entry_appended", entry: { type: "custom", customType,
 * data } }`, and the extension hook that writes it is awaited before the
 * `agent_settled` event is emitted, so the record always reaches P3 before the
 * turn settles. This module only reads the record; the adapter decides what
 * to do with it (an `awaiting-human` record becomes the thread's pending
 * user-input request, with `question` as the prompt).
 *
 * Every consumer must keep working when the emitter is absent (older Phi), so
 * nothing here is required: a missing or malformed record yields `undefined`.
 */
import { phiRecordField, phiRecordString } from "./PhiRpc.ts";

export const PHI_WORKSPACE_STATE_ENTRY = "workspace-state";

export const PHI_WORKSPACE_END_STATES = [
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
  readonly source: "tool" | "classifier" | undefined;
  readonly ts: number | undefined;
}

/**
 * Reads a `workspace-state` record out of a Phi RPC `entry_appended` record.
 * Returns `undefined` for any other entry (other extensions append custom
 * entries too, e.g. plannotator) and for a record whose `end_state` is not one
 * of the contract's four values.
 */
export function phiWorkspaceStateFromEntryAppended(
  record: unknown,
): PhiWorkspaceStateRecord | undefined {
  const entry = phiRecordField(record, "entry");
  if (phiRecordString(entry, "type") !== "custom") return undefined;
  if (phiRecordString(entry, "customType") !== PHI_WORKSPACE_STATE_ENTRY) return undefined;
  return phiWorkspaceStateFromData(phiRecordField(entry, "data"));
}

export function phiWorkspaceStateFromData(data: unknown): PhiWorkspaceStateRecord | undefined {
  const endState = phiRecordString(data, "end_state");
  if (!endState || !isEndState(endState)) return undefined;
  const question = phiRecordString(data, "question")?.trim();
  const rawOpenItems = phiRecordField(data, "open_items");
  const openItems = Array.isArray(rawOpenItems)
    ? rawOpenItems
        .flatMap((item) => (typeof item === "string" ? [item.trim()] : []))
        .filter((item) => item.length > 0)
    : [];
  const feads = phiRecordField(data, "feads");
  const feadsEpic =
    phiRecordString(data, "feads_epic")?.trim() ?? phiRecordString(feads, "epic")?.trim();
  const source = phiRecordString(data, "source");
  const ts = phiRecordField(data, "ts");
  return {
    endState,
    question: question && question.length > 0 ? question : undefined,
    openItems,
    feadsEpic: feadsEpic && feadsEpic.length > 0 ? feadsEpic : undefined,
    source: source === "tool" || source === "classifier" ? source : undefined,
    ts: typeof ts === "number" && Number.isFinite(ts) ? ts : undefined,
  };
}

function isEndState(value: string): value is PhiWorkspaceEndState {
  return (PHI_WORKSPACE_END_STATES as ReadonlyArray<string>).includes(value);
}

/**
 * Prompt text for the pending user-input request. The contract requires
 * `question` for `awaiting-human`, but the heuristic classifier may record
 * the state without one; the panel still needs a non-empty prompt.
 */
export function phiWorkspaceStateQuestion(record: PhiWorkspaceStateRecord): string {
  return record.question ?? "Phi is waiting on your decision.";
}
