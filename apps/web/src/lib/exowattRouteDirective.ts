/**
 * Exowatt: the `<route_to>` block a relay message may end with.
 *
 * The Command Center's Route-to control appended it to name the thread(s) a
 * relay should forward the user's words to; the relay prompt still reads
 * it. The control is gone, but messages sent while it existed carry the
 * block, so the chat keeps stripping it from the user's bubble and showing
 * the route as a caption, the same way terminal and element contexts are
 * carried. Pure string functions.
 */
import type { ThreadId } from "@t3tools/contracts";

/** What the user's bubble shows: the targets, with a null id for "new thread". */
export interface ExowattDisplayedRouteTarget {
  readonly threadId: ThreadId | null;
  readonly title: string;
}

const NEW_THREAD_LINE = "- new thread";
const TARGET_LINE = /^- "(.*)" \(thread ([^)\s]+)\)$/;
const TRAILING_BLOCK = /(?:^|\n\n)<route_to>\n([\s\S]*?)\n<\/route_to>\s*$/;

export interface ExtractedRouteDirective {
  readonly promptText: string;
  readonly targets: ReadonlyArray<ExowattDisplayedRouteTarget>;
}

/** Split a sent message into the user's words and the route it was given. */
export function extractTrailingRouteDirective(prompt: string): ExtractedRouteDirective {
  const match = TRAILING_BLOCK.exec(prompt);
  if (!match) return { promptText: prompt, targets: [] };
  const targets: ExowattDisplayedRouteTarget[] = [];
  for (const line of (match[1] ?? "").split("\n")) {
    if (line === NEW_THREAD_LINE) {
      targets.push({ threadId: null, title: "a new thread" });
      continue;
    }
    const target = TARGET_LINE.exec(line);
    if (target) {
      targets.push({ threadId: target[2] as ThreadId, title: target[1] ?? "" });
    }
  }
  if (targets.length === 0) return { promptText: prompt, targets: [] };
  return { promptText: prompt.slice(0, match.index).trimEnd(), targets };
}

/** "→ Update README, Colour" / "→ a new thread" — the bubble's caption. */
export function formatRouteCaption(targets: ReadonlyArray<ExowattDisplayedRouteTarget>): string {
  return `→ ${targets.map((target) => target.title).join(", ")}`;
}
