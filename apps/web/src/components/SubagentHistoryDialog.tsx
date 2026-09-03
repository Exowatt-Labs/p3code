/**
 * exowatt: per-agent drill-down. Opens from an Agents-panel row and shows the
 * agent's whole recorded trail in order: start, status changes, progress,
 * tool events, provider-supplied messages / reasoning summaries, usage
 * frames, result or error — each stamped with its time.
 *
 * Data: the newest page comes from getSubagentHistory (event log, so it
 * survives restarts); the thread's live activity stream appends rows while
 * the dialog is open; older pages load on demand. Telemetry is what the
 * provider reported; fields it never returned are labelled unavailable.
 */
import {
  appendLiveSubagentActivities,
  deriveSubagentHistory,
  deriveSubagentTelemetry,
  subagentHistorySourceKey,
  type SubagentHistoryEntry,
  type SubagentHistorySource,
} from "@t3tools/client-runtime/state/subagentHistory";
import {
  EXOWATT_SUBAGENT_STATUS_LABELS,
  ExowattStatusLight,
  resolveExowattSubagentStatus,
} from "~/components/ExowattIconStatusIndicator";
import {
  formatSubagentModelLabel,
  formatSubagentTokenCount,
  type RuntimeSubagent,
} from "@t3tools/client-runtime/state/subagentRuntime";
import type { EnvironmentId, OrchestrationThreadActivity, ThreadId } from "@t3tools/contracts";
import { useEffect, useMemo, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { cn } from "~/lib/utils";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useEnvironmentQuery } from "~/state/query";

const EMPTY_SOURCES: ReadonlyArray<SubagentHistorySource> = [];
const PAGE_SIZE = 200;

function formatTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString([], { hour12: false });
}

function formatDay(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString();
}

const KIND_LABEL: Record<SubagentHistoryEntry["kind"], string> = {
  start: "start",
  status: "status",
  progress: "step",
  tool: "tool",
  message: "message",
  reasoning: "reasoning",
  usage: "usage",
  error: "error",
  result: "result",
};

function EntryRow({ entry }: { entry: SubagentHistoryEntry }) {
  const tone =
    entry.kind === "error"
      ? "text-destructive-foreground"
      : entry.kind === "result"
        ? "text-success-foreground"
        : entry.kind === "reasoning" || entry.kind === "message"
          ? "text-foreground"
          : "text-muted-foreground";
  return (
    <li className="grid grid-cols-[4.25rem_4.5rem_minmax(0,1fr)] gap-x-2 py-0.5 text-xs">
      <time
        dateTime={entry.at}
        aria-label={`${formatDay(entry.at)} ${formatTime(entry.at)}`}
        className="font-mono text-[.65rem] tabular-nums text-muted-foreground/70"
      >
        {formatTime(entry.at)}
      </time>
      <span className="font-mono text-[.65rem] uppercase tracking-wider text-muted-foreground/60">
        {KIND_LABEL[entry.kind]}
      </span>
      <div className={cn("min-w-0", tone)}>
        {entry.kind === "status" && entry.status ? (
          <span className="inline-flex items-center gap-1.5">
            <ExowattStatusLight
              status={resolveExowattSubagentStatus(entry.status)}
              label={EXOWATT_SUBAGENT_STATUS_LABELS[entry.status]}
              compact
            />
            {EXOWATT_SUBAGENT_STATUS_LABELS[entry.status]}
          </span>
        ) : entry.kind === "usage" && entry.usage ? (
          <span className="font-mono tabular-nums">
            {formatSubagentTokenCount(entry.usage.totalTokens)} tok
            {entry.usage.reasoningOutputTokens !== undefined
              ? ` · ${formatSubagentTokenCount(entry.usage.reasoningOutputTokens)} reasoning`
              : ""}
            {entry.usage.toolUses !== undefined ? ` · ${entry.usage.toolUses} tools` : ""}
          </span>
        ) : (
          <>
            <span className="break-words">{entry.title}</span>
            {entry.body ? (
              <pre className="mt-0.5 whitespace-pre-wrap break-words font-sans text-foreground/90">
                {entry.body}
              </pre>
            ) : null}
          </>
        )}
      </div>
    </li>
  );
}

function TelemetryGrid({
  entries,
  provider,
}: {
  entries: ReadonlyArray<SubagentHistoryEntry>;
  provider: string | null;
}) {
  const telemetry = useMemo(() => deriveSubagentTelemetry(entries), [entries]);
  const unavailable = `not reported by ${provider ?? "this provider"}`;
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-1 font-mono text-[.7rem] sm:grid-cols-3">
      {telemetry.fields.map((field) => (
        <div key={field.label} className="flex min-w-0 flex-col">
          <dt className="truncate text-muted-foreground/70">{field.label}</dt>
          <dd
            className={cn(
              "tabular-nums",
              field.value === null && "italic text-muted-foreground/60",
            )}
          >
            {field.value === null ? unavailable : field.value.toLocaleString()}
          </dd>
        </div>
      ))}
      <div className="flex min-w-0 flex-col">
        <dt className="truncate text-muted-foreground/70">Reasoning summaries</dt>
        <dd
          className={cn(
            "tabular-nums",
            telemetry.reasoningSummaryCount === 0 && "italic text-muted-foreground/60",
          )}
        >
          {telemetry.reasoningSummaryCount === 0
            ? `none ${unavailable}`
            : telemetry.reasoningSummaryCount.toLocaleString()}
        </dd>
      </div>
    </dl>
  );
}

/**
 * Newest page first; each answered page is appended to the slices and the
 * cursor moves to its `nextBefore` only when the user asks for more.
 */
function useSubagentHistorySources({
  environmentId,
  threadId,
  taskId,
  activities,
}: {
  environmentId: EnvironmentId | null;
  threadId: ThreadId | null;
  taskId: string;
  activities: ReadonlyArray<OrchestrationThreadActivity>;
}) {
  const [cursor, setCursor] = useState<number | null>(null);
  const [pages, setPages] = useState<{
    key: string;
    loaded: ReadonlyArray<SubagentHistorySource>;
    cursors: ReadonlyArray<number | null>;
  }>({ key: taskId, loaded: EMPTY_SOURCES, cursors: [] });
  const query = useEnvironmentQuery(
    environmentId !== null && threadId !== null
      ? orchestrationEnvironment.subagentHistory({
          environmentId,
          input: {
            threadId,
            taskId,
            limit: PAGE_SIZE,
            ...(cursor === null ? {} : { before: cursor }),
          },
        })
      : null,
  );

  // Render-time merge (so the first paint already shows the answered page and
  // the current live rows); the effects only persist what has been seen.
  const answered =
    pages.key === taskId ? pages : { key: taskId, loaded: EMPTY_SOURCES, cursors: [] };
  const loaded = useMemo(() => {
    if (query.data === null || answered.cursors.includes(cursor)) return answered.loaded;
    // Pages only ever go older, so a new answer is prepended.
    return [...query.data.entries, ...answered.loaded];
  }, [answered, cursor, query.data]);
  useEffect(() => {
    if (loaded !== answered.loaded) {
      setPages({ key: taskId, loaded, cursors: [...answered.cursors, cursor] });
    }
  }, [answered, cursor, loaded, taskId]);

  // Pages are requested oldest-last, so the latest answer's nextBefore is
  // always the cursor that continues paging.
  const oldestNext = query.data?.nextBefore ?? null;

  // Live rows: the thread stream replaces a task's progress row in place, so
  // every changed (id, createdAt) is a new tick to remember.
  const [live, setLive] = useState<{
    key: string;
    sources: ReadonlyArray<SubagentHistorySource>;
  }>({ key: taskId, sources: EMPTY_SOURCES });
  const liveSeen = live.key === taskId ? live.sources : EMPTY_SOURCES;
  const liveSources = useMemo(
    () => appendLiveSubagentActivities(liveSeen, activities, taskId),
    [activities, liveSeen, taskId],
  );
  useEffect(() => {
    if (liveSources !== liveSeen) setLive({ key: taskId, sources: liveSources });
  }, [liveSeen, liveSources, taskId]);

  const sources = useMemo(() => {
    if (loaded.length === 0) return liveSources;
    // A live row already served by the page is a duplicate (same id+createdAt).
    const seen = new Set(loaded.map(subagentHistorySourceKey));
    const extra = liveSources.filter((source) => !seen.has(subagentHistorySourceKey(source)));
    return extra.length === 0 ? loaded : [...loaded, ...extra];
  }, [loaded, liveSources]);

  const firstPageLoaded = answered.cursors.length > 0 || query.data !== null;
  return {
    sources,
    isLoadingFirst: !firstPageLoaded && query.isPending,
    isLoadingMore: firstPageLoaded && query.isPending,
    error: query.error,
    retry: query.refresh,
    canLoadMore: firstPageLoaded && oldestNext !== null && !query.isPending,
    loadMore: () => {
      if (oldestNext !== null) setCursor(oldestNext);
    },
    offline: environmentId === null || threadId === null,
  };
}

export function SubagentHistoryDialog({
  agent,
  environmentId,
  threadId,
  provider,
  activities,
  onClose,
}: {
  agent: RuntimeSubagent | null;
  environmentId: EnvironmentId | null;
  threadId: ThreadId | null;
  provider: string | null;
  activities: ReadonlyArray<OrchestrationThreadActivity>;
  onClose: () => void;
}) {
  return (
    <Dialog open={agent !== null} onOpenChange={(open) => (open ? null : onClose())}>
      <DialogPopup className="flex max-h-[85vh] w-[min(56rem,calc(100vw-1rem))] max-w-none flex-col overflow-hidden p-0 sm:w-[min(56rem,calc(100vw-2rem))]">
        {agent ? (
          <SubagentHistoryBody
            key={agent.id}
            agent={agent}
            environmentId={environmentId}
            threadId={threadId}
            provider={provider}
            activities={activities}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

export function SubagentHistoryBody({
  agent,
  environmentId,
  threadId,
  provider,
  activities,
}: {
  agent: RuntimeSubagent;
  environmentId: EnvironmentId | null;
  threadId: ThreadId | null;
  provider: string | null;
  activities: ReadonlyArray<OrchestrationThreadActivity>;
}) {
  const history = useSubagentHistorySources({
    environmentId,
    threadId,
    taskId: agent.id,
    activities,
  });
  const entries = useMemo(
    () => deriveSubagentHistory(history.sources, agent.id),
    [history.sources, agent.id],
  );
  const modelLabel = formatSubagentModelLabel(agent.model, agent.effort);

  // Follow the tail while the agent is live and the reader is already at the bottom.
  const listRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  useEffect(() => {
    const node = listRef.current;
    if (node && stickToBottom.current) node.scrollTop = node.scrollHeight;
  }, [entries.length]);

  return (
    <>
      <DialogHeader className="border-b border-border/70 px-4 py-3 sm:px-6">
        <DialogTitle className="flex items-center gap-2 text-base">
          <ExowattStatusLight
            status={resolveExowattSubagentStatus(agent.status)}
            label={EXOWATT_SUBAGENT_STATUS_LABELS[agent.status]}
            compact
          />
          <span className="truncate">{agent.title}</span>
        </DialogTitle>
        <DialogDescription className="font-mono text-[.7rem]">
          {[
            EXOWATT_SUBAGENT_STATUS_LABELS[agent.status],
            agent.role,
            modelLabel,
            provider,
            agent.startedAt
              ? `started ${formatDay(agent.startedAt)} ${formatTime(agent.startedAt)}`
              : null,
            agent.completedAt ? `ended ${formatTime(agent.completedAt)}` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </DialogDescription>
      </DialogHeader>
      <section className="border-b border-border/60 px-4 py-3 sm:px-6" aria-label="Token telemetry">
        <TelemetryGrid entries={entries} provider={provider} />
        <p className="mt-2 text-[.65rem] text-muted-foreground/70">
          Reasoning summaries are shown only when the provider returns them. Hidden chain-of-thought
          is never exposed or reconstructed.
        </p>
      </section>
      <div
        ref={listRef}
        onScroll={(event) => {
          const node = event.currentTarget;
          stickToBottom.current = node.scrollHeight - node.scrollTop - node.clientHeight < 24;
        }}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-3 sm:px-6"
        role="region"
        aria-label={`${agent.title} history`}
        aria-live="polite"
        tabIndex={0}
      >
        <div className="mb-2 flex items-center gap-2 text-[.65rem] font-medium uppercase tracking-wider text-muted-foreground">
          <span>History ({entries.length})</span>
          {history.canLoadMore ? (
            <Button size="xs" variant="ghost-muted" onClick={history.loadMore}>
              Load earlier
            </Button>
          ) : null}
          {history.isLoadingMore ? <span className="normal-case">Loading earlier…</span> : null}
        </div>
        {history.error ? (
          <div className="mb-2 flex items-center gap-2 rounded-md border border-destructive/40 px-2 py-1.5 text-xs text-destructive-foreground">
            <span className="min-w-0 flex-1">Could not load history: {history.error}</span>
            <Button size="xs" variant="ghost-muted" onClick={history.retry}>
              Retry
            </Button>
          </div>
        ) : null}
        {history.offline && entries.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            History is available once this thread is connected to its environment.
          </p>
        ) : history.isLoadingFirst && entries.length === 0 ? (
          <p className="text-xs text-muted-foreground">Loading history…</p>
        ) : entries.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            Nothing recorded for this agent yet. Steps appear here as the provider reports them.
          </p>
        ) : (
          <ol className="flex flex-col divide-y divide-border/30">
            {entries.map((entry) => (
              <EntryRow key={entry.key} entry={entry} />
            ))}
          </ol>
        )}
        {agent.runHandles?.transcriptDir || agent.runHandles?.sessionUrl ? (
          <p className="mt-3 break-all font-mono text-[.65rem] text-muted-foreground">
            {agent.runHandles.sessionUrl ?? agent.runHandles.transcriptDir}
          </p>
        ) : null}
      </div>
    </>
  );
}
