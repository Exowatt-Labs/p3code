/**
 * Exowatt: data binding for generated views. A spec can name a thread
 * (`{ "$thread": id }`) or a slice of the open signals (`{ "$signals": … }`)
 * instead of copying their state in; this fills those in from live data.
 */
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type {
  ExowattThreadSignal,
  GenUiAction,
  GenUiLane,
  GenUiRowItem,
  GenUiRows,
  GenUiSignalsQuery,
} from "@t3tools/contracts";

type Thread = Pick<
  EnvironmentThreadShell,
  "id" | "title" | "latestRun" | "hasPendingApprovals" | "hasPendingUserInput"
>;

export interface GenUiBindContext {
  readonly findThread: (threadId: string | undefined) => Thread | null;
  /** Open, non-panel signals, oldest first. */
  readonly signals: ReadonlyArray<ExowattThreadSignal>;
}

const WORKING = new Set(["preparing", "queued", "starting", "running"]);

/** A thread's lane: its newest open signal, else what its run state says. */
export function threadLane(thread: Thread | null, latest: ExowattThreadSignal | null): GenUiLane {
  if (latest && latest.lane !== "ui") return latest.lane;
  if (!thread) return "neutral";
  if (thread.hasPendingApprovals || thread.hasPendingUserInput) return "yellow";
  const status = thread.latestRun?.status;
  if (status === "failed") return "red";
  if (status !== undefined && WORKING.has(status)) return "info";
  return "neutral";
}

/** The one button a bound row gets, picked by its lane. */
export function defaultActions(lane: GenUiLane, threadId: string): GenUiAction[] {
  switch (lane) {
    case "yellow":
      return [{ label: "Reply", action: "quick_prompt", threadId, primary: true }];
    case "green":
      return [{ label: "Settle", action: "settle_thread", threadId }];
    case "red":
      return [{ label: "Restart", action: "restart_thread", threadId }];
    // Quiet rows need no button: a click on the row opens its peek.
    case "info":
    case "neutral":
      return [];
  }
}

export function matchSignals(
  signals: ReadonlyArray<ExowattThreadSignal>,
  query: GenUiSignalsQuery,
): ExowattThreadSignal[] {
  const threadIds = query.threadIds ? new Set(query.threadIds) : null;
  // Agents sometimes repeat a signal; keep the newest per thread and title.
  const newest = new Map<string, ExowattThreadSignal>();
  for (const signal of signals) {
    if (signal.lane === "ui") continue;
    if (query.lane !== undefined && signal.lane !== query.lane) continue;
    if (threadIds !== null && !threadIds.has(signal.threadId)) continue;
    const key = `${signal.threadId}\u0000${signal.title}`;
    newest.delete(key);
    newest.set(key, signal);
  }
  return [...newest.values()];
}

/** Rows as plain items: bound threads and signal queries filled from live data. */
export function resolveRows(rows: GenUiRows, context: GenUiBindContext): GenUiRowItem[] {
  if (!Array.isArray(rows)) {
    const { $signals: query } = rows as { $signals: GenUiSignalsQuery };
    return matchSignals(context.signals, query)
      .toReversed()
      .slice(0, query.limit ?? 12)
      .map((signal) => {
        const lane = signal.lane as GenUiLane;
        return {
          title: signal.title,
          detail: context.findThread(signal.threadId)?.title ?? undefined,
          snippet: signal.detail ?? undefined,
          lane,
          threadId: signal.threadId,
          actions: defaultActions(lane, signal.threadId),
        };
      });
  }
  return rows.map((row) => {
    if (!("$thread" in row)) return row;
    const thread = context.findThread(row.$thread);
    const latest = context.signals.findLast((signal) => signal.threadId === row.$thread) ?? null;
    const lane = threadLane(thread, latest);
    return {
      title: row.title ?? thread?.title ?? "Unknown thread",
      detail: row.detail,
      snippet: latest ? (latest.detail ?? latest.title) : undefined,
      lane,
      threadId: row.$thread,
      actions: row.actions ?? defaultActions(lane, row.$thread),
    };
  });
}

/** A Metric's value: a literal, or the live count of a signal query. */
export function metricValue(
  value: string | number | { readonly $signals: GenUiSignalsQuery },
  signals: ReadonlyArray<ExowattThreadSignal>,
): string {
  if (typeof value === "object") return String(matchSignals(signals, value.$signals).length);
  return String(value);
}
