/**
 * Phi subagent lifecycle normalization.
 *
 * Phi's built-in `subagent` tool runs children as isolated `phi --mode json -p`
 * processes. In RPC mode the tool returns immediately ("background" mode) with
 * a roster snapshot in `result.details.runs`, streams live run state to the
 * superview transport (a Unix socket P3 owns per session, see PhiSuperview.ts),
 * and delivers final results as a `subagent-results` custom message. All three
 * describe the same run objects with slightly different field names; this
 * module folds them into one snapshot shape the adapter can emit as P3
 * `task.*` runtime events.
 */
import type { RuntimeTaskStatus, RuntimeTaskUsage } from "@t3tools/contracts";

import { phiRecordField, phiRecordString } from "./PhiRpc.ts";

export const PHI_SUBAGENT_TOOL = "subagent";
export const PHI_SUBAGENT_RESULTS_MESSAGE = "subagent-results";
export const PHI_SUBAGENT_LOST_MESSAGE = "subagent-lost";
export const PHI_SUBAGENT_STALL_MESSAGE = "subagent-stall-note";

const SUMMARY_MAX_CHARS = 4_000;

export type PhiSubagentRunStatus =
  | "pending"
  | "running"
  | "idle"
  | "done"
  | "failed"
  | "aborted"
  | "unknown";

export interface PhiSubagentUsage {
  readonly input: number;
  readonly output: number;
  readonly turns: number;
  readonly toolCalls: number | undefined;
  readonly costUsd: number | undefined;
}

export interface PhiSubagentSnapshot {
  readonly runId: string;
  readonly name: string;
  readonly handle: string | undefined;
  readonly task: string | undefined;
  readonly agentName: string | undefined;
  readonly model: string | undefined;
  readonly status: PhiSubagentRunStatus;
  readonly activity: string | undefined;
  readonly lastToolName: string | undefined;
  readonly errorMessage: string | undefined;
  readonly finalText: string | undefined;
  readonly usage: PhiSubagentUsage | undefined;
  readonly startedAt: number | undefined;
  readonly endedAt: number | undefined;
  /**
   * Exowatt: the P3 thread this run is listening to, when the run declared
   * one (`monitorTarget: { threadId }` on the run / superview agent record).
   * Set by Command Center relay listeners; absent for ordinary subagents.
   */
  readonly monitorTargetThreadId: string | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * Exowatt: `monitorTarget` as a `{ threadId }` record or a bare thread-id
 * string; anything else is treated as "no target".
 */
export function phiSubagentMonitorTargetThreadId(value: unknown): string | undefined {
  const target = phiRecordField(value, "monitorTarget");
  if (typeof target === "string") return nonEmpty(target);
  return isRecord(target) ? nonEmpty(phiRecordString(target, "threadId")) : undefined;
}

function normalizeStatus(value: unknown): PhiSubagentRunStatus {
  switch (value) {
    case "pending":
      return "pending";
    case "running":
    case "working":
      return "running";
    case "idle":
      return "idle";
    case "done":
      return "done";
    case "failed":
      return "failed";
    case "aborted":
      return "aborted";
    default:
      return "unknown";
  }
}

export function isTerminalPhiSubagentStatus(status: PhiSubagentRunStatus): boolean {
  return status === "done" || status === "failed" || status === "aborted";
}

/** Maps a Phi run status onto the shared non-terminal task vocabulary. */
export function phiSubagentTaskStatus(status: PhiSubagentRunStatus): RuntimeTaskStatus | undefined {
  switch (status) {
    case "pending":
      return "pending";
    case "running":
      return "running";
    case "idle":
      return "idle";
    case "done":
      return "completed";
    case "failed":
      return "failed";
    case "aborted":
      return "cancelled";
    case "unknown":
      return undefined;
  }
}

/** Maps a terminal Phi run status onto task.completed's status literal. */
export function phiSubagentCompletionStatus(
  status: PhiSubagentRunStatus,
): "completed" | "failed" | "stopped" {
  switch (status) {
    case "failed":
      return "failed";
    case "aborted":
      return "stopped";
    default:
      return "completed";
  }
}

export function phiSubagentTypedUsage(
  usage: PhiSubagentUsage | undefined,
  startedAt: number | undefined,
  endedAt: number | undefined,
): RuntimeTaskUsage | undefined {
  if (!usage) return undefined;
  const input = Math.max(0, Math.round(usage.input));
  const output = Math.max(0, Math.round(usage.output));
  const durationMs =
    startedAt !== undefined && endedAt !== undefined && endedAt >= startedAt
      ? Math.round(endedAt - startedAt)
      : undefined;
  return {
    totalTokens: input + output,
    inputTokens: input,
    outputTokens: output,
    ...(usage.toolCalls !== undefined
      ? { toolUses: Math.max(0, Math.round(usage.toolCalls)) }
      : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
  };
}

/**
 * Human-readable result for the Agents pane. Failed/aborted runs surface their
 * error first; Phi's own failure report (finalText) follows when present.
 */
export function phiSubagentSummary(snapshot: PhiSubagentSnapshot): string | undefined {
  const parts: string[] = [];
  if (snapshot.status === "failed" || snapshot.status === "aborted") {
    if (snapshot.errorMessage) parts.push(snapshot.errorMessage);
  }
  if (snapshot.finalText) parts.push(snapshot.finalText);
  const text = nonEmpty(parts.join("\n\n"));
  return text ? truncate(text, SUMMARY_MAX_CHARS) : undefined;
}

/**
 * A run entry as carried by the `subagent` tool result / update
 * (`details.runs[]`) and by the `subagent-results` custom message.
 */
export function phiSubagentFromRun(value: unknown): PhiSubagentSnapshot | undefined {
  if (!isRecord(value)) return undefined;
  const runId = nonEmpty(phiRecordString(value, "runId")) ?? nonEmpty(phiRecordString(value, "id"));
  if (!runId) return undefined;
  const name =
    nonEmpty(phiRecordString(value, "name")) ?? nonEmpty(phiRecordString(value, "handle")) ?? runId;
  const usageRecord = phiRecordField(value, "usage");
  const usage: PhiSubagentUsage | undefined = isRecord(usageRecord)
    ? {
        input: readNumber(usageRecord.input) ?? 0,
        output: readNumber(usageRecord.output) ?? 0,
        turns: readNumber(usageRecord.turns) ?? 0,
        toolCalls: readNumber(usageRecord.toolCalls),
        costUsd: readNumber(usageRecord.cost),
      }
    : undefined;
  const timeline = phiRecordField(value, "timeline");
  const lastTool = Array.isArray(timeline)
    ? timeline.toReversed().find((item) => isRecord(item) && item.kind === "tool")
    : undefined;
  return {
    runId,
    name,
    handle: nonEmpty(phiRecordString(value, "handle")),
    task: nonEmpty(phiRecordString(value, "task")),
    agentName: nonEmpty(phiRecordString(value, "agentName")),
    model: nonEmpty(phiRecordString(value, "model")),
    status: normalizeStatus(value.status),
    activity: nonEmpty(phiRecordString(value, "activity")),
    lastToolName: isRecord(lastTool) ? nonEmpty(phiRecordString(lastTool, "name")) : undefined,
    errorMessage: nonEmpty(phiRecordString(value, "errorMessage")),
    finalText: nonEmpty(phiRecordString(value, "finalText")),
    usage,
    startedAt: readNumber(value.startedAt),
    endedAt: readNumber(value.endedAt),
    monitorTargetThreadId: phiSubagentMonitorTargetThreadId(value),
  };
}

/** Every run snapshot inside a `subagent` tool result or update payload. */
export function phiSubagentRunsFromToolResult(result: unknown): ReadonlyArray<PhiSubagentSnapshot> {
  const details = phiRecordField(result, "details");
  const runs = phiRecordField(details, "runs");
  if (!Array.isArray(runs)) return [];
  return runs.flatMap((run) => {
    const snapshot = phiSubagentFromRun(run);
    return snapshot ? [snapshot] : [];
  });
}

/**
 * A `subagent_update` / `subagent_end` superview event's `agent` record, as
 * published by the parent's SubagentStatusPublisher. Main-agent rows
 * (`kind: "main"`, the parent's own presence) are not subagents.
 */
export function phiSubagentFromSuperviewAgent(value: unknown): PhiSubagentSnapshot | undefined {
  if (!isRecord(value) || value.kind !== "subagent") return undefined;
  const runId =
    nonEmpty(phiRecordString(value, "runId")) ?? nonEmpty(phiRecordString(value, "agentKey"));
  if (!runId) return undefined;
  const name =
    nonEmpty(phiRecordString(value, "displayName")) ??
    nonEmpty(phiRecordString(value, "handle")) ??
    runId;
  const activityRecord = phiRecordField(value, "activity");
  const activity = isRecord(activityRecord)
    ? nonEmpty(phiRecordString(activityRecord, "tool"))
    : nonEmpty(typeof activityRecord === "string" ? activityRecord : undefined);
  const safeActivity = phiRecordField(value, "safeActivity");
  const lastToolName =
    isRecord(safeActivity) && safeActivity.kind === "tool"
      ? nonEmpty(phiRecordString(safeActivity, "name"))
      : undefined;
  const tokens = phiRecordField(value, "tokens");
  const usage: PhiSubagentUsage = {
    input: isRecord(tokens) ? (readNumber(tokens.input) ?? 0) : 0,
    output: isRecord(tokens) ? (readNumber(tokens.output) ?? 0) : 0,
    turns: readNumber(value.turns) ?? 0,
    toolCalls: undefined,
    costUsd: readNumber(value.costUsd),
  };
  return {
    runId,
    name,
    handle: nonEmpty(phiRecordString(value, "handle")),
    task: undefined,
    agentName: undefined,
    model: nonEmpty(phiRecordString(value, "model")),
    status: normalizeStatus(value.status),
    activity,
    lastToolName,
    errorMessage: undefined,
    finalText: undefined,
    usage,
    startedAt: readNumber(value.startedAt),
    endedAt: readNumber(value.endedAt),
    monitorTargetThreadId: phiSubagentMonitorTargetThreadId(value),
  };
}

/** Run ids named by a `subagent-lost` custom message (`details.runIds`). */
export interface PhiLostSubagentRun {
  readonly runId: string;
  readonly name: string;
}

/**
 * `subagent-lost` details carry parallel `runIds` / `names` arrays. The name
 * falls back to the run id so a run the adapter never tracked still gets a
 * usable title.
 */
export function phiLostSubagentRuns(details: unknown): ReadonlyArray<PhiLostSubagentRun> {
  const runIds = phiRecordField(details, "runIds");
  if (!Array.isArray(runIds)) return [];
  const namesField = phiRecordField(details, "names");
  const names = Array.isArray(namesField) ? namesField : [];
  return runIds.flatMap((id, index) => {
    const runId = nonEmpty(typeof id === "string" ? id : undefined);
    if (!runId) return [];
    const name = names[index];
    return [{ runId, name: nonEmpty(typeof name === "string" ? name : undefined) ?? runId }];
  });
}

export function isPhiSubagentLaunch(args: unknown): boolean {
  if (!isRecord(args)) return false;
  const action = args.action;
  if (action !== undefined && action !== "run") return false;
  return typeof args.task === "string" || Array.isArray(args.tasks) || Array.isArray(args.chain);
}
