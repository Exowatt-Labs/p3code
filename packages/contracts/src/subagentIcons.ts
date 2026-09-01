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
] as const;

export const SubagentIconName = Schema.Literals(SUBAGENT_ICON_NAMES);
export type SubagentIconName = typeof SubagentIconName.Type;

const SUBAGENT_ICON_NAME_SET: ReadonlySet<string> = new Set(SUBAGENT_ICON_NAMES);
const GENERIC_FALLBACK_ICON_NAMES = SUBAGENT_ICON_NAMES;

const CONTEXT_ICON_RULES: ReadonlyArray<{
  readonly pattern: RegExp;
  readonly icon: SubagentIconName;
}> = [
  { pattern: /\b(auth|security|permission|access|credential|secret)\w*\b/i, icon: "shield-check" },
  { pattern: /\b(test|spec|qa|verify|validation|coverage)\w*\b/i, icon: "flask-conical" },
  { pattern: /\b(deploy|release|cloud|infra|docker|kubernetes|hosting)\w*\b/i, icon: "cloud" },
  { pattern: /\b(design|ui|ux|brand|visual|style|layout)\w*\b/i, icon: "palette" },
  { pattern: /\b(database|sql|schema|migration|persistence|storage)\w*\b/i, icon: "database" },
  { pattern: /\b(research|search|investigate|explore|discover|audit)\w*\b/i, icon: "search" },
  { pattern: /\b(debug|bug|defect|regression|fix)\w*\b/i, icon: "bug" },
  { pattern: /\b(code|implement|refactor|develop|engineer|build)\w*\b/i, icon: "code-2" },
  { pattern: /\b(api|network|integration|protocol|socket)\w*\b/i, icon: "network" },
  { pattern: /\b(performance|benchmark|latency|metric|profile)\w*\b/i, icon: "gauge" },
  { pattern: /\b(document|docs|readme|write|proposal|report)\w*\b/i, icon: "file-text" },
  { pattern: /\b(git|pull request|pr|branch|merge|review)\w*\b/i, icon: "git-pull-request" },
  { pattern: /\b(shell|terminal|command|cli|script)\w*\b/i, icon: "terminal" },
];

export function isSubagentIconName(value: unknown): value is SubagentIconName {
  return typeof value === "string" && SUBAGENT_ICON_NAME_SET.has(value);
}

/**
 * Stable context-aware fallback. Recognizable responsibilities map to semantic
 * icons; unknown work hashes across the non-generic allowlist.
 */
export function fallbackSubagentIconName(context: string): SubagentIconName {
  const semantic = CONTEXT_ICON_RULES.find(({ pattern }) => pattern.test(context));
  if (semantic) {
    return semantic.icon;
  }

  let hash = 0x811c9dc5;
  for (let index = 0; index < context.length; index += 1) {
    hash ^= context.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return GENERIC_FALLBACK_ICON_NAMES[(hash >>> 0) % GENERIC_FALLBACK_ICON_NAMES.length] ?? "code-2";
}
