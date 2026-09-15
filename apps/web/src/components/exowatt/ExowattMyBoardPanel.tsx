/**
 * /agents › My board: the configured actor's side of feads. Two lists from the
 * server poller — "In progress" (my in_progress beads, stalest first) and
 * "Needs me" (mentions, assignments, comments on my beads, finished
 * dependencies) — each row opening the feads dashboard, plus the one write
 * action in v1: Ack, which posts to /api/notifications/ack and removes the
 * row at once (restored with a toast if feads refuses).
 *
 * @module ExowattMyBoardPanel
 */
import type { EnvironmentId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { memo, useCallback, useEffect, useMemo, useState } from "react";

import {
  useExowattFeadsInbox,
  useExowattFeadsMyIssues,
  useExowattFeadsStatus,
} from "../../hooks/useExowattFeads";
import { useNowMinute } from "../../hooks/useNowMinute";
import { exowattFeadsEnvironment } from "../../state/exowattFeads";
import {
  buildMyBoardView,
  type ExowattMyBoardIssueRow,
  type ExowattMyBoardList,
  type ExowattMyBoardNeedsMeRow,
} from "../../state/exowattFeadsMyBoard.logic";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { ExowattAgentsSectionHeader } from "./ExowattAgentsSectionHeader";
import { ExowattOpenBeadThreadMenu } from "./ExowattOpenBeadThreadMenu";
import {
  FeadsUnconfiguredSentence,
  openFeadsLink,
  SectionSentence,
} from "./exowattAgentsSectionParts";
import type { ExowattAgentsSectionId } from "./useExowattAgentsSections";

const EMPTY_HIDDEN: ReadonlySet<string> = new Set();

function describeFailure(cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause);
  if (typeof error === "object" && error !== null && "reason" in error) {
    const reason = (error as { readonly reason?: unknown }).reason;
    if (typeof reason === "string" && reason.length > 0) return reason;
  }
  return error instanceof Error && error.message.length > 0 ? error.message : "feads refused.";
}

function ListLabel({ children }: { readonly children: string }) {
  return <h3 className="px-2 pb-1 text-xs font-medium text-muted-foreground">{children}</h3>;
}

function ListStateSentence<Row>({
  list,
  unavailable,
  empty,
}: {
  readonly list: ExowattMyBoardList<Row>;
  readonly unavailable: string;
  readonly empty: string;
}) {
  if (list.state === "unavailable") return <SectionSentence>{unavailable}</SectionSentence>;
  if (list.state === "waiting") {
    return list.error ? (
      <SectionSentence tone="error">feads: {list.error}</SectionSentence>
    ) : (
      <SectionSentence>Waiting for feads…</SectionSentence>
    );
  }
  return (
    <>
      {list.error ? (
        <SectionSentence tone="error">Last poll failed: {list.error}</SectionSentence>
      ) : null}
      {list.rows.length === 0 ? <SectionSentence>{empty}</SectionSentence> : null}
    </>
  );
}

const InProgressRow = memo(function InProgressRow({
  row,
  environmentId,
}: {
  readonly row: ExowattMyBoardIssueRow;
  readonly environmentId: EnvironmentId | null;
}) {
  return (
    <li
      data-my-board-issue={row.id}
      className="group grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-2"
    >
      <button
        type="button"
        onClick={() => openFeadsLink(row.url)}
        aria-label={`Open ${row.id} in feads`}
        className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 rounded-md px-2 py-1 text-left hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:outline-none"
      >
        <span className="min-w-0 truncate text-sm">{row.label}</span>
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
          {[row.ageLabel, row.blocked ? "blocked" : null].filter(Boolean).join(" · ")}
        </span>
      </button>
      {environmentId === null ? null : (
        <ExowattOpenBeadThreadMenu
          environmentId={environmentId}
          issueId={row.id}
          label={row.label}
        />
      )}
    </li>
  );
});

const NeedsMeRow = memo(function NeedsMeRow({
  row,
  onAck,
  acking,
  environmentId,
}: {
  readonly row: ExowattMyBoardNeedsMeRow;
  readonly onAck: (id: string) => void;
  readonly acking: boolean;
  readonly environmentId: EnvironmentId | null;
}) {
  const heading = [row.actor, row.typeLabel].filter(Boolean).join(" ");
  const title = row.issueTitle ?? row.issueId ?? heading;
  const open = row.url === null ? undefined : () => openFeadsLink(row.url!);
  return (
    <li
      data-my-board-notification={row.id}
      className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 rounded-md px-2 py-1.5"
    >
      <button
        type="button"
        onClick={open}
        disabled={open === undefined}
        aria-label={`Open ${title} in feads`}
        className="min-w-0 text-left focus-visible:outline-none disabled:cursor-default [&:not(:disabled)]:hover:text-foreground"
      >
        <span className="block truncate text-xs text-muted-foreground">
          {heading}
          {row.ageLabel ? <span className="tabular-nums"> · {row.ageLabel}</span> : null}
        </span>
        <span className="block truncate text-sm font-medium">{title}</span>
        {row.snippet ? (
          <span className="block truncate text-xs text-muted-foreground">{row.snippet}</span>
        ) : null}
      </button>
      <span className="flex shrink-0 items-center gap-1">
        {environmentId !== null && row.issueId !== null ? (
          <ExowattOpenBeadThreadMenu
            environmentId={environmentId}
            issueId={row.issueId}
            label={title}
          />
        ) : null}
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={acking}
          onClick={() => onAck(row.id)}
          aria-label={`Acknowledge: ${title}`}
        >
          Ack
        </Button>
      </span>
    </li>
  );
});

export function ExowattMyBoardPanel({
  collapsed,
  onToggle,
}: {
  readonly collapsed: boolean;
  readonly onToggle: (id: ExowattAgentsSectionId) => void;
}) {
  const { environmentId, status } = useExowattFeadsStatus();
  const enabled = !collapsed && status?.configured === true;
  const { snapshot: issues } = useExowattFeadsMyIssues({ enabled });
  const { snapshot: inbox } = useExowattFeadsInbox({ enabled });
  const ack = useAtomCommand(exowattFeadsEnvironment.ackNotifications, { reportFailure: false });

  // Rows acknowledged here and not yet confirmed gone by a poll.
  const [hidden, setHidden] = useState<ReadonlySet<string>>(EMPTY_HIDDEN);
  const [acking, setAcking] = useState<ReadonlySet<string>>(EMPTY_HIDDEN);
  useEffect(() => {
    // Once feads no longer reports a row, forget we hid it, so the set stays small.
    if (inbox === null) return;
    setHidden((previous) => {
      if (previous.size === 0) return previous;
      const next = new Set(
        [...previous].filter((id) => inbox.notifications.some((row) => row.id === id)),
      );
      return next.size === previous.size ? previous : next;
    });
  }, [inbox]);

  const nowMinute = useNowMinute();
  // Minute-granular clock, re-read when a snapshot lands so ages are right on arrival.
  const now = useMemo(() => Date.now(), [nowMinute, issues, inbox]);
  const view = useMemo(
    () => buildMyBoardView({ status, issues, inbox, now, hiddenNotificationIds: hidden }),
    [status, issues, inbox, now, hidden],
  );

  const acknowledge = useCallback(
    (id: string) => {
      if (environmentId === null) return;
      setHidden((previous) => new Set(previous).add(id));
      setAcking((previous) => new Set(previous).add(id));
      void (async () => {
        const result = await ack({ environmentId, input: { ids: [id] } });
        setAcking((previous) => {
          const next = new Set(previous);
          next.delete(id);
          return next;
        });
        if (result._tag === "Failure") {
          setHidden((previous) => {
            const next = new Set(previous);
            next.delete(id);
            return next;
          });
          toastManager.add({
            type: "error",
            title: "feads did not acknowledge that",
            description: describeFailure(result.cause),
          });
        }
      })();
    },
    [ack, environmentId],
  );

  const aside = view.configured
    ? [
        view.inProgress.state === "ready" ? `${view.inProgress.rows.length} in progress` : null,
        view.needsMe.state === "ready"
          ? `${view.needsMe.rows.length} ${view.needsMe.rows.length === 1 ? "needs" : "need"} you`
          : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

  return (
    <section aria-label="My board" data-my-board-configured={view.configured}>
      <ExowattAgentsSectionHeader
        id="my-board"
        title="My board"
        source="feads"
        aside={aside || undefined}
        collapsed={collapsed}
        onToggle={onToggle}
      />
      {collapsed ? null : (
        <div id="exowatt-agents-section-my-board" className="pb-2">
          {!view.configured ? (
            <FeadsUnconfiguredSentence what="your beads and inbox" />
          ) : (
            <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
              <div className="min-w-0">
                <ListLabel>In progress</ListLabel>
                <ListStateSentence
                  list={view.inProgress}
                  unavailable="feads hasn't opened your bead list to agents yet."
                  empty="Nothing in progress."
                />
                {view.inProgress.rows.length > 0 ? (
                  <ul className="max-h-[40vh] overflow-y-auto overscroll-y-contain">
                    {view.inProgress.rows.map((row) => (
                      <InProgressRow key={row.id} row={row} environmentId={environmentId} />
                    ))}
                  </ul>
                ) : null}
              </div>
              <div className="min-w-0">
                <ListLabel>Needs me</ListLabel>
                <ListStateSentence
                  list={view.needsMe}
                  unavailable="feads hasn't opened your inbox to agents yet."
                  empty="Nothing needs you."
                />
                {view.needsMe.rows.length > 0 ? (
                  <ul className="max-h-[40vh] overflow-y-auto overscroll-y-contain">
                    {view.needsMe.rows.map((row) => (
                      <NeedsMeRow
                        key={row.id}
                        row={row}
                        onAck={acknowledge}
                        acking={acking.has(row.id)}
                        environmentId={environmentId}
                      />
                    ))}
                  </ul>
                ) : null}
                {view.fyiCount > 0 ? (
                  <p className="px-2 pt-1 text-[11px] text-muted-foreground/70">
                    {view.fyiCount} more unread, informational
                  </p>
                ) : null}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
