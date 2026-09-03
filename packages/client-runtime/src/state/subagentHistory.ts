/**
 * exowatt: per-agent drill-down model. Turns one subagent's persisted
 * activity rows (paged from the event log by getSubagentHistory, plus the
 * live rows the thread subscription streams) into a chronological list of
 * typed entries, and aggregates the token telemetry the providers actually
 * reported. Anything a provider did not return is reported as unavailable,
 * never inferred.
 */
import type { OrchestrationThreadActivity } from "@t3tools/contracts";

import {
  asSubagentUsage,
  mergeSubagentUsageMax,
  type RuntimeSubagentStatus,
  type SubagentUsage,
} from "./subagentRuntime.ts";

export interface SubagentHistorySource {
  /** Event-log sequence when the row came from the server page; live rows have none. */
  readonly sequence: number | null;
  readonly activity: OrchestrationThreadActivity;
}

export type SubagentHistoryEntryKind =
  | "start"
  | "status"
  | "progress"
  | "tool"
  | "message"
  | "reasoning"
  | "usage"
  | "error"
  | "result";

export interface SubagentHistoryEntry {
  readonly key: string;
  readonly at: string;
  readonly kind: SubagentHistoryEntryKind;
  readonly title: string;
  readonly body: string | null;
  readonly status: RuntimeSubagentStatus | null;
  readonly usage: SubagentUsage | null;
}

const KNOWN_STATUSES: ReadonlySet<string> = new Set([
  "pending",
  "running",
  "waiting",
  "idle",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);

const COMPLETED_STATUS: ReadonlyMap<string, RuntimeSubagentStatus> = new Map([
  ["completed", "completed"],
  ["failed", "failed"],
  ["stopped", "interrupted"],
]);

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function asStatus(value: unknown): RuntimeSubagentStatus | undefined {
  return typeof value === "string" && KNOWN_STATUSES.has(value)
    ? (value as RuntimeSubagentStatus)
    : undefined;
}

function payloadOf(activity: OrchestrationThreadActivity): Record<string, unknown> | null {
  return typeof activity.payload === "object" && activity.payload !== null
    ? (activity.payload as Record<string, unknown>)
    : null;
}

/** Rows that belong to this agent: task rows by taskId, attributed tool rows by agentId. */
export function isSubagentHistoryActivity(
  activity: OrchestrationThreadActivity,
  agentId: string,
): boolean {
  const payload = payloadOf(activity);
  if (!payload) return false;
  if (activity.kind.startsWith("task.")) return payload.taskId === agentId;
  if (activity.kind.startsWith("tool.")) {
    return payload.taskId === agentId || payload.agentId === agentId;
  }
  return false;
}

export function subagentHistorySourceKey(source: SubagentHistorySource): string {
  return `${source.activity.id}\u0000${source.activity.createdAt}`;
}

/**
 * Appends live thread rows for this agent that the loaded history does not
 * already hold. The projection replaces a task's progress row in place (same
 * id, new createdAt), so identity is (id, createdAt) — every tick is new.
 */
export function appendLiveSubagentActivities(
  existing: ReadonlyArray<SubagentHistorySource>,
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  agentId: string,
): ReadonlyArray<SubagentHistorySource> {
  const seen = new Set(existing.map(subagentHistorySourceKey));
  let next: SubagentHistorySource[] | null = null;
  for (const activity of activities) {
    if (!isSubagentHistoryActivity(activity, agentId)) continue;
    const source: SubagentHistorySource = { sequence: null, activity };
    const key = subagentHistorySourceKey(source);
    if (seen.has(key)) continue;
    seen.add(key);
    (next ??= [...existing]).push(source);
  }
  return next ?? existing;
}

/**
 * Total order: server sequence when both sides have one, else createdAt,
 * then id. Live rows always postdate the loaded page in practice; the
 * createdAt fallback keeps them ordered against each other.
 */
function compareSources(a: SubagentHistorySource, b: SubagentHistorySource): number {
  if (a.sequence !== null && b.sequence !== null) return a.sequence - b.sequence;
  return (
    a.activity.createdAt.localeCompare(b.activity.createdAt) ||
    a.activity.id.localeCompare(b.activity.id)
  );
}

/**
 * A usage row is worth a line only when the token picture moved. Claude sends
 * a usage frame after every tool call with just `toolUses` bumped; the tool
 * row already says that, and the telemetry grid still merges every frame.
 */
function usageChanged(previous: SubagentUsage | null, next: SubagentUsage | null): boolean {
  if (next === null) return false;
  if (previous === null) return true;
  return (
    previous.totalTokens !== next.totalTokens ||
    previous.inputTokens !== next.inputTokens ||
    previous.outputTokens !== next.outputTokens ||
    previous.cachedInputTokens !== next.cachedInputTokens ||
    previous.reasoningOutputTokens !== next.reasoningOutputTokens
  );
}

export function deriveSubagentHistory(
  sources: ReadonlyArray<SubagentHistorySource>,
  agentId: string,
): ReadonlyArray<SubagentHistoryEntry> {
  const ordered = sources
    .filter((source) => isSubagentHistoryActivity(source.activity, agentId))
    .slice()
    .sort(compareSources);

  const entries: SubagentHistoryEntry[] = [];
  let status: RuntimeSubagentStatus | null = null;
  let usage: SubagentUsage | null = null;
  let lastBodyKey: string | null = null;
  let lastUsageIndex = -1;

  const push = (
    source: SubagentHistorySource,
    index: number,
    entry: Omit<SubagentHistoryEntry, "key" | "at">,
  ) => {
    // Consecutive duplicates (e.g. the same "thinking" heartbeat re-persisted)
    // collapse; a different kind or body always lands.
    const bodyKey = `${entry.kind}\u0000${entry.title}\u0000${entry.body ?? ""}`;
    if (entry.kind !== "status" && entry.kind !== "usage" && bodyKey === lastBodyKey) return;
    lastBodyKey = bodyKey;
    entries.push({
      key: `${subagentHistorySourceKey(source)}\u0000${index}`,
      at: source.activity.createdAt,
      ...entry,
    });
  };
  const transition = (source: SubagentHistorySource, next: RuntimeSubagentStatus) => {
    if (next === status) return;
    status = next;
    push(source, entries.length, {
      kind: "status",
      title: next,
      body: null,
      status: next,
      usage: null,
    });
  };
  const usageTick = (source: SubagentHistorySource, payload: Record<string, unknown>) => {
    const merged = mergeSubagentUsageMax(usage, asSubagentUsage(payload.typedUsage));
    const changed = usageChanged(usage, merged);
    usage = merged;
    if (!changed) {
      // Keep the last usage row cumulative (toolUses/duration) without a new line.
      if (lastUsageIndex !== -1 && merged) {
        entries[lastUsageIndex] = { ...entries[lastUsageIndex]!, usage: merged };
      }
      return;
    }
    lastUsageIndex = entries.length;
    push(source, entries.length, {
      kind: "usage",
      title: "Usage",
      body: null,
      status: null,
      usage: merged,
    });
  };

  for (const source of ordered) {
    const { activity } = source;
    const payload = payloadOf(activity);
    if (!payload) continue;
    const base = { status: null, usage: null } as const;

    switch (activity.kind) {
      case "task.started": {
        push(source, entries.length, {
          kind: "start",
          title: asString(payload.title) ?? asString(payload.detail) ?? "Started",
          body: asString(payload.detail) ?? null,
          ...base,
        });
        status = "running";
        break;
      }
      case "task.progress": {
        const explicit = asStatus(payload.status);
        if (explicit) transition(source, explicit);
        else if (status === null && payload.usageSnapshot !== true) status = "running";
        const summary = asString(payload.summary);
        if (summary) {
          push(source, entries.length, { kind: "progress", title: summary, body: null, ...base });
        } else {
          const toolName = asString(payload.lastToolName);
          if (toolName) {
            push(source, entries.length, { kind: "tool", title: toolName, body: null, ...base });
          }
        }
        const reasoning = asString(payload.reasoningSummary);
        if (reasoning) {
          push(source, entries.length, {
            kind: "reasoning",
            title: "Reasoning summary",
            body: reasoning,
            ...base,
          });
        }
        const message = asString(payload.messageText);
        if (message) {
          push(source, entries.length, {
            kind: "message",
            title: "Message",
            body: message,
            ...base,
          });
        }
        const error = asString(payload.error);
        if (error)
          push(source, entries.length, { kind: "error", title: "Error", body: error, ...base });
        usageTick(source, payload);
        break;
      }
      case "task.updated": {
        const explicit = asStatus(payload.status);
        if (explicit) transition(source, explicit);
        const error = asString(payload.error);
        if (error)
          push(source, entries.length, { kind: "error", title: "Error", body: error, ...base });
        break;
      }
      case "task.completed": {
        const next = COMPLETED_STATUS.get(asString(payload.status) ?? "") ?? "completed";
        transition(source, next);
        const summary = asString(payload.summary) ?? asString(payload.detail);
        if (summary) {
          push(source, entries.length, {
            kind: next === "failed" ? "error" : "result",
            title: next === "failed" ? "Error" : "Result",
            body: summary,
            ...base,
          });
        }
        usageTick(source, payload);
        break;
      }
      case "tool.progress": {
        const toolName = asString(payload.toolName);
        if (!toolName) break;
        const elapsed =
          typeof payload.elapsedSeconds === "number" ? ` · ${payload.elapsedSeconds}s` : "";
        push(source, entries.length, {
          kind: "tool",
          title: `${toolName}${elapsed}`,
          body: null,
          ...base,
        });
        break;
      }
      case "tool.started":
      case "tool.updated":
      case "tool.completed": {
        const phase = activity.kind.slice("tool.".length);
        const title = activity.summary || asString(payload.itemType) || "Tool";
        const detail = asString(payload.detail) ?? null;
        const toolStatus = asString(payload.status);
        push(source, entries.length, {
          kind: "tool",
          title: `${title} · ${toolStatus ?? phase}`,
          body: detail,
          ...base,
        });
        break;
      }
      default:
        break;
    }
  }

  return entries;
}

export interface SubagentTelemetryField {
  readonly label: string;
  /** Formatted value, or null when the provider never reported this field. */
  readonly value: number | null;
}

export interface SubagentTelemetry {
  readonly usage: SubagentUsage | null;
  readonly fields: ReadonlyArray<SubagentTelemetryField>;
  /** Count of provider-supplied reasoning summaries in the history. */
  readonly reasoningSummaryCount: number;
  readonly messageCount: number;
  readonly toolEventCount: number;
  readonly statusChangeCount: number;
}

/**
 * Cumulative telemetry (max-merge, same rule as the panel fold). A field is
 * null when no usage frame ever carried it; the UI must render that as
 * "not reported by <provider>" rather than 0 — Claude and Phi never report
 * reasoning tokens for subagents, Codex does when its API returns them.
 */
export function deriveSubagentTelemetry(
  entries: ReadonlyArray<SubagentHistoryEntry>,
): SubagentTelemetry {
  let usage: SubagentUsage | null = null;
  let reasoningSummaryCount = 0;
  let messageCount = 0;
  let toolEventCount = 0;
  let statusChangeCount = 0;
  for (const entry of entries) {
    if (entry.usage) usage = mergeSubagentUsageMax(usage, entry.usage);
    if (entry.kind === "reasoning") reasoningSummaryCount += 1;
    if (entry.kind === "message") messageCount += 1;
    if (entry.kind === "tool") toolEventCount += 1;
    if (entry.kind === "status") statusChangeCount += 1;
  }
  const field = (label: string, value: number | undefined): SubagentTelemetryField => ({
    label,
    value: value ?? null,
  });
  return {
    usage,
    fields: [
      field("Total tokens", usage?.totalTokens),
      field("Input tokens", usage?.inputTokens),
      field("Cached input tokens", usage?.cachedInputTokens),
      field("Output tokens", usage?.outputTokens),
      field("Reasoning (thinking) tokens", usage?.reasoningOutputTokens),
      field("Tool uses", usage?.toolUses),
      field("Duration (ms)", usage?.durationMs),
    ],
    reasoningSummaryCount,
    messageCount,
    toolEventCount,
    statusChangeCount,
  };
}
