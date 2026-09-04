/**
 * Exowatt Command Center: the composer's Route-to choice, carried on the
 * message itself.
 *
 * The relay never chooses where the user's words go. The composer appends a
 * trailing `<route_to>` block naming the target(s); the relay reads it and
 * forwards the text above the block verbatim (or starts a new thread with
 * it). The chat strips the block from the user's bubble and shows the route
 * as a caption instead, the same way terminal and element contexts are
 * carried. Pure string functions; the relay's prompt describes the block.
 */
import type { ThreadId } from "@t3tools/contracts";

export interface ExowattRouteTarget {
  readonly threadId: ThreadId;
  readonly title: string;
}

/** Where a message goes: every connected thread, one of them, or a new thread. */
export type ExowattRouteSelection =
  | { readonly kind: "all" }
  | { readonly kind: "thread"; readonly threadId: ThreadId }
  | { readonly kind: "new" };

export const ROUTE_ALL: ExowattRouteSelection = { kind: "all" };
export const ROUTE_NEW: ExowattRouteSelection = { kind: "new" };

/** What the user's bubble shows: the targets, with a null id for "new thread". */
export interface ExowattDisplayedRouteTarget {
  readonly threadId: ThreadId | null;
  readonly title: string;
}

const OPEN = "<route_to>";
const CLOSE = "</route_to>";
const FORWARD_INSTRUCTION =
  "Forward the message above, verbatim, to each thread listed here, then wait on each until it reaches a milestone.";
const NEW_THREAD_INSTRUCTION =
  "Start a new thread with the message above as its first turn, then wait on it until it reaches a milestone.";
const NEW_THREAD_LINE = "- new thread";
const TARGET_LINE = /^- "(.*)" \(thread ([^)\s]+)\)$/;
const TRAILING_BLOCK = /(?:^|\n\n)<route_to>\n([\s\S]*?)\n<\/route_to>\s*$/;

/**
 * The targets a selection resolves to. "All connected" with nothing connected
 * means a new thread; a remembered thread that has since gone falls back to
 * everything still connected.
 */
export function resolveRouteTargets(
  selection: ExowattRouteSelection,
  connected: ReadonlyArray<ExowattRouteTarget>,
): ReadonlyArray<ExowattRouteTarget> | "new" {
  switch (selection.kind) {
    case "new":
      return "new";
    case "all":
      return connected.length > 0 ? connected : "new";
    case "thread": {
      const target = connected.find((candidate) => candidate.threadId === selection.threadId);
      return target ? [target] : resolveRouteTargets(ROUTE_ALL, connected);
    }
  }
}

/** Append the route block; the text is returned untouched when there is no route. */
export function appendRouteDirective(
  text: string,
  targets: ReadonlyArray<ExowattRouteTarget> | "new" | null,
): string {
  if (targets === null || (targets !== "new" && targets.length === 0)) return text;
  const lines =
    targets === "new"
      ? [NEW_THREAD_INSTRUCTION, NEW_THREAD_LINE]
      : [
          FORWARD_INSTRUCTION,
          ...targets.map(
            (target) => `- "${target.title.replace(/"/g, "'")}" (thread ${target.threadId})`,
          ),
        ];
  const block = `${OPEN}\n${lines.join("\n")}\n${CLOSE}`;
  const trimmed = text.trimEnd();
  return trimmed.length > 0 ? `${trimmed}\n\n${block}` : block;
}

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
