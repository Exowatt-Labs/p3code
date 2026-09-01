import * as Schema from "effect/Schema";

/**
 * Lucide icons available to direct-spawn subagents. Keeping this list small
 * and shared prevents model output from becoming an arbitrary component name.
 */
export const SUBAGENT_ICON_NAMES = [
  "search",
  "code-2",
  "shield-check",
  "bug",
  "flask-conical",
  "database",
  "server",
  "cloud",
  "globe",
  "palette",
  "panels-top-left",
  "file-text",
  "book-open",
  "git-pull-request",
  "git-branch",
  "terminal",
  "settings",
  "wrench",
  "gauge",
  "chart-no-axes-combined",
  "lock-keyhole",
  "network",
  "cpu",
  "bot",
] as const;

export const SubagentIconName = Schema.Literals(SUBAGENT_ICON_NAMES);
export type SubagentIconName = typeof SubagentIconName.Type;

const SUBAGENT_ICON_NAME_SET: ReadonlySet<string> = new Set(SUBAGENT_ICON_NAMES);

export function isSubagentIconName(value: unknown): value is SubagentIconName {
  return typeof value === "string" && SUBAGENT_ICON_NAME_SET.has(value);
}

/**
 * Stable FNV-1a fallback. The task id is the persisted subagent identity, so
 * the same agent keeps the same icon across reloads and model failures.
 */
export function fallbackSubagentIconName(seed: string): SubagentIconName {
  let hash = 0x811c9dc5;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return SUBAGENT_ICON_NAMES[(hash >>> 0) % SUBAGENT_ICON_NAMES.length] ?? "bot";
}
