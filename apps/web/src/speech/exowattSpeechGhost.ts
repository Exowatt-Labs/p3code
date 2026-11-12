// Exowatt: live dictation as ghost text in the composer. The partial transcript is merged into a
// copy of the frozen draft with the controller's own commit rule, so the ghost lands where the
// final transcript will. The draft itself is only written by the final commit.
import { resolveTranscriptCommit } from "@t3tools/client-runtime/voice-input";
import type { SpeechStreamText } from "@t3tools/contracts";

export type ExowattSpeechGhost = {
  /** The draft with the partial transcript merged in. */
  readonly text: string;
  /** The partial transcript's range in `text`, without boundary spaces. */
  readonly start: number;
  readonly end: number;
};

export function resolveExowattSpeechGhost(
  draft: { readonly text: string; readonly selection: { start: number; end: number } } | null,
  preview: SpeechStreamText | null,
  language: string,
): ExowattSpeechGhost | null {
  if (!draft || !preview) return null;
  const spoken = `${preview.committed}${preview.tentative}`;
  const snapshot = { ownerKey: "", revision: 0, ...draft };
  const result = resolveTranscriptCommit(snapshot, snapshot, spoken, language);
  if (result.kind !== "commit") return null;
  const removed = draft.selection.end - draft.selection.start;
  let end = result.selection.start;
  let start = end - (result.text.length - draft.text.length + removed);
  while (start < end && /\s/u.test(result.text[start]!)) start += 1;
  while (end > start && /\s/u.test(result.text[end - 1]!)) end -= 1;
  return { text: result.text, start, end };
}
