import {
  fallbackSubagentIconName,
  type OrchestrationThread,
  type SubagentIconName,
} from "@t3tools/contracts";
import * as Duration from "effect/Duration";

import { DEFAULT_THREAD_TITLE } from "../threadTitles.ts";

/**
 * Exowatt: per-thread sidebar icons reuse the direct-subagent Luna selection
 * (same allowlist, same prompt path, same timeout). These helpers decide which
 * threads qualify and shape the thread into the subagent prompt's inputs.
 */

/** Only this many icon-less threads are backfilled per server start. */
export const EXOWATT_THREAD_ICON_BACKFILL_LIMIT = 40;
/** Backfill runs two Luna calls at a time, spaced so it never crowds real turns. */
export const EXOWATT_THREAD_ICON_BACKFILL_CONCURRENCY = 2;
export const EXOWATT_THREAD_ICON_BACKFILL_SPACING = Duration.millis(750);

const MAX_TITLE_CHARS = 120;
const MAX_DESCRIPTION_CHARS = 1_500;

export type ExowattThreadIconThread = Pick<
  OrchestrationThread,
  "id" | "title" | "messages" | "icon" | "deletedAt" | "archivedAt" | "updatedAt"
>;

export interface ExowattThreadIconSelection {
  readonly title: string;
  readonly description: string;
  readonly parentContext: string;
  readonly fallbackIcon: SubagentIconName;
}

function firstLine(text: string): string {
  return text.trim().split(/\r?\n/, 1)[0]?.trim() ?? "";
}

function limit(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : `${text.slice(0, maxChars - 1)}…`;
}

export function exowattThreadFirstUserMessage(
  thread: Pick<OrchestrationThread, "messages">,
): OrchestrationThread["messages"][number] | undefined {
  return thread.messages.find(
    (message) =>
      message.role === "user" &&
      (message.text.trim().length > 0 || (message.attachments?.length ?? 0) > 0),
  );
}

export function exowattThreadHasDefaultTitle(title: string): boolean {
  return title.trim() === DEFAULT_THREAD_TITLE;
}

/**
 * A thread needs an icon once it has content to describe and none stored yet.
 * Threads that only carry the default title and no prompt stay on the generic
 * client glyph until the user actually says something.
 */
export function exowattThreadNeedsIcon(thread: ExowattThreadIconThread): boolean {
  if (thread.deletedAt !== null || thread.icon != null) {
    return false;
  }
  return exowattThreadFirstUserMessage(thread) !== undefined;
}

export function exowattThreadIconSelection(
  thread: ExowattThreadIconThread,
  projectTitle: string | undefined,
): ExowattThreadIconSelection | undefined {
  const firstUserMessage = exowattThreadFirstUserMessage(thread);
  if (!firstUserMessage) {
    return undefined;
  }
  const promptText = firstUserMessage.text.trim();
  const attachmentNames = (firstUserMessage.attachments ?? [])
    .map((attachment) => attachment.name)
    .filter((name) => name.trim().length > 0);
  const title = exowattThreadHasDefaultTitle(thread.title)
    ? limit(firstLine(promptText) || attachmentNames[0] || thread.title.trim(), MAX_TITLE_CHARS)
    : limit(thread.title.trim(), MAX_TITLE_CHARS);
  const description = limit(
    [
      promptText,
      ...(attachmentNames.length > 0 ? [`[Attachments: ${attachmentNames.join(", ")}]`] : []),
    ]
      .filter((part) => part.length > 0)
      .join("\n"),
    MAX_DESCRIPTION_CHARS,
  );
  const parentContext = [
    projectTitle ? `Project: ${projectTitle}` : undefined,
    "This is a top-level chat thread in the coding agent sidebar, not a subagent.",
    "Choose the icon that best represents the work the user asked for in this thread.",
  ]
    .filter((line): line is string => line !== undefined)
    .join("\n");
  return {
    title,
    description: description.length > 0 ? description : title,
    parentContext,
    fallbackIcon: fallbackSubagentIconName(`${title}\n${description}`),
  };
}

/**
 * Icon-less threads ordered so the ones the user sees first (live, recently
 * touched) get their Luna icon first; archived threads queue behind them.
 */
export function exowattThreadIconBackfillCandidates<T extends ExowattThreadIconThread>(
  threads: ReadonlyArray<T>,
  maxCandidates = EXOWATT_THREAD_ICON_BACKFILL_LIMIT,
): ReadonlyArray<T> {
  return threads
    .filter((thread) => exowattThreadNeedsIcon(thread))
    .toSorted((left, right) => {
      const leftArchived = left.archivedAt !== null ? 1 : 0;
      const rightArchived = right.archivedAt !== null ? 1 : 0;
      if (leftArchived !== rightArchived) {
        return leftArchived - rightArchived;
      }
      return right.updatedAt.localeCompare(left.updatedAt);
    })
    .slice(0, maxCandidates);
}
