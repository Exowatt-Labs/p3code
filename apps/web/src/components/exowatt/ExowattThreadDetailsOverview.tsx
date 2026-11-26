import type { ScopedThreadRef } from "@t3tools/contracts";
import { formatWorkingDurationLabel } from "@t3tools/client-runtime/state/models";
import { BoxesIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useOpenLink } from "~/browser/useOpenLink";
import { useNowMinute } from "~/hooks/useNowMinute";
import { usePrimarySettings } from "~/hooks/useSettings";
import { useThreadHubOverlay } from "~/hooks/useThreadHubOverlay";
import {
  buildHubModel,
  deriveHubArtifacts,
  hubArtifactKey,
  pullRequestRef,
} from "~/lib/hubArtifacts";
import { applyHubOverlay } from "~/lib/hubOverlay";
import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useQuietThreadShell, useTimelineVisibleTurnItems } from "~/state/entities";
import { formatRelativeTimeLabel, formatUpcomingTimestamp } from "~/timestampFormat";

import { ThreadDetailsControl } from "../chat/ThreadDetailsControl";
import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
  THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
  THREAD_DETAILS_PANEL_STATUS_DOT_CLASS,
} from "../chat/threadDetailsPanelStyles";
import { HubArtifactRow } from "../hub/HubArtifactRow";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  exowattThreadDetailsOutputs,
  resolveExowattThreadStatus,
  type ExowattThreadStatus,
  type ExowattThreadStatusTone,
} from "./exowattThreadDetails";

const OUTPUT_ROWS = 5;

const DOT_CLASS: Record<ExowattThreadStatusTone, string> = {
  "needs-you": "bg-indigo-500 dark:bg-indigo-300/90",
  working: "bg-sky-500 dark:bg-sky-300/80",
  waiting: "bg-muted-foreground",
  failed: "bg-red-500 dark:bg-red-300/90",
  snoozed: "bg-muted-foreground/60",
  done: "bg-muted-foreground/45",
  idle: "bg-muted-foreground/40",
};

function notify(title: string, type: "success" | "error" = "success") {
  toastManager.add(stackedThreadToast({ type, title }));
}

function StatusTime({ time }: { time: NonNullable<ExowattThreadStatus["time"]> }) {
  const nowMinute = useNowMinute();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const now = Date.parse(`${nowMinute}:00Z`);
  const label =
    time.kind === "elapsed"
      ? formatWorkingDurationLabel(now - Date.parse(time.at))
      : time.kind === "until"
        ? `until ${formatUpcomingTimestamp(time.at, timestampFormat, now)}`
        : formatRelativeTimeLabel(time.at, now);
  return (
    <span className="ms-auto shrink-0 text-xs text-muted-foreground tabular-nums">{label}</span>
  );
}

/** What the thread is doing or waiting on, the first thing Collin looks for, under its agent. */
export function ExowattThreadDetailsStatus({
  threadRef,
  header,
}: {
  threadRef: ScopedThreadRef;
  header?: ReactNode;
}) {
  const shell = useQuietThreadShell(threadRef);
  const nowMinute = useNowMinute();
  if (shell === null) return null;
  const status = resolveExowattThreadStatus(shell, Date.parse(`${nowMinute}:00Z`));
  return (
    <ThreadDetailsSection
      headingId="thread-details-status-heading"
      title="Status"
      showHeading={false}
      separated={false}
    >
      <div className="flex flex-col pb-1" data-exowatt-thread-status={status.tone}>
        {header ? <div className="pt-0.5 pb-1">{header}</div> : null}
        <div className={cn("flex items-center", THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS)}>
          <span aria-hidden className="flex size-4 shrink-0 items-center justify-center">
            <span className={cn(THREAD_DETAILS_PANEL_STATUS_DOT_CLASS, DOT_CLASS[status.tone])} />
          </span>
          <span className="truncate">{status.label}</span>
          {status.time ? <StatusTime time={status.time} /> : null}
        </div>
        {status.detail ? (
          <p className="line-clamp-4 ps-8 pe-2 text-xs leading-4.5 break-words text-muted-foreground">
            {status.detail}
          </p>
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}

/** The newest things the thread made (docs, links, previews), with the Hub one click away. */
export function ExowattThreadDetailsOutputs({
  threadRef,
  workspaceRoot,
}: {
  threadRef: ScopedThreadRef;
  workspaceRoot: string | null;
}) {
  const shell = useQuietThreadShell(threadRef);
  // Held through streamed text, so a long answer does not rescan the thread on every token.
  const visibleItems = useTimelineVisibleTurnItems(threadRef);
  const overlay = useThreadHubOverlay(threadRef);
  const openLink = useOpenLink(threadRef);
  const items = visibleItems.filter((row) => row.visibility !== "inherited").map((row) => row.item);
  const derived = deriveHubArtifacts({ items, pullRequests: shell?.pullRequests ?? [] });
  const overlaid = applyHubOverlay(derived, overlay.entries);
  const model = buildHubModel(overlaid.visible, {
    turnFilter: "all",
    latestRunId: shell?.latestRun?.runId ?? null,
  });
  const linkedPullRequestKeys = new Set(
    (shell?.pullRequests ?? []).map((link) => pullRequestRef(link).key),
  );
  const { rows, total } = exowattThreadDetailsOutputs(
    model.outputs,
    OUTPUT_ROWS,
    linkedPullRequestKeys,
  );
  if (rows.length === 0) return null;
  return (
    <ThreadDetailsSection headingId="thread-details-outputs-heading" title="Outputs">
      <div className="flex flex-col gap-0.5" data-exowatt-thread-outputs>
        {rows.map((artifact) => (
          <HubArtifactRow
            key={hubArtifactKey(artifact)}
            artifact={artifact}
            pathRoots={{ worktreePath: shell?.worktreePath ?? null, projectRoot: workspaceRoot }}
            onOpenFile={(path) => useRightPanelStore.getState().openFile(threadRef, path)}
            openUrl={(url) => {
              if (url) void openLink(url).catch(() => notify("Failed to open link", "error"));
            }}
            copyText={(value, what) => {
              void navigator.clipboard
                ?.writeText(value)
                .then(() => notify(`Copied ${what}`))
                .catch(() => notify(`Failed to copy ${what}`, "error"));
            }}
          />
        ))}
        <ThreadDetailsControl
          size="xs"
          variant="ghost"
          part="row"
          tone="muted"
          onClick={() => useRightPanelStore.getState().open(threadRef, "hub")}
        >
          {/* The Hub rows above box their icons, so this label lines up with theirs. */}
          <span className="-ms-1 me-0.5 flex size-6 shrink-0 items-center justify-center">
            <BoxesIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
          </span>
          <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>
            {total > rows.length ? `All ${total} in Hub` : "Open Hub"}
          </span>
        </ThreadDetailsControl>
      </div>
    </ThreadDetailsSection>
  );
}
