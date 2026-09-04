/**
 * /agents › My board: pure derivation from the feads status, my-issues and
 * inbox snapshots into the two lists the panel draws — "In progress" (my
 * in_progress beads, stalest first) and "Needs me" (notifications that ask
 * something of me, newest first). No clocks other than the `now` passed in.
 */
import {
  exowattFeadsIssueUrl,
  type ExowattFeadsInboxSnapshot,
  type ExowattFeadsIssue,
  type ExowattFeadsMyIssuesSnapshot,
  type ExowattFeadsNotification,
  type ExowattFeadsNotificationType,
  type ExowattFeadsStatus,
} from "@t3tools/contracts";

import { formatAgentwatchRelative } from "./exowattFeadsAgentwatch.logic";

/** Notification types that ask for a human decision or reply; the rest is FYI. */
export const EXOWATT_NEEDS_ME_TYPES: ReadonlySet<ExowattFeadsNotificationType> = new Set([
  "mention",
  "assigned",
  "comment_on_owned",
  "dependency_completed",
]);

export const EXOWATT_NEEDS_ME_TYPE_LABELS: Readonly<Record<ExowattFeadsNotificationType, string>> =
  {
    mention: "mentioned you",
    assigned: "assigned to you",
    comment_on_owned: "commented on your bead",
    update_on_commented: "updated a bead you commented on",
    dependency_completed: "a dependency finished",
    other: "notified you",
  };

export type ExowattMyBoardListState = "unavailable" | "waiting" | "ready";

export interface ExowattMyBoardIssueRow {
  readonly id: string;
  readonly boardId: string | null;
  readonly title: string;
  /** `board-id · title`, or the title alone when the board is unknown. */
  readonly label: string;
  readonly updatedAt: number | null;
  /** "updated 3h ago"; null when feads sent no timestamp. */
  readonly ageLabel: string | null;
  readonly blocked: boolean;
  readonly url: string;
}

export interface ExowattMyBoardNeedsMeRow {
  readonly id: string;
  readonly type: ExowattFeadsNotificationType;
  readonly typeLabel: string;
  readonly actor: string | null;
  readonly issueId: string | null;
  readonly issueTitle: string | null;
  readonly snippet: string | null;
  readonly createdAt: number | null;
  readonly ageLabel: string | null;
  readonly url: string | null;
}

export interface ExowattMyBoardList<Row> {
  readonly state: ExowattMyBoardListState;
  readonly rows: ReadonlyArray<Row>;
  /** Last fetch error while rows are shown (stale) or awaited; null when healthy. */
  readonly error: string | null;
}

export interface ExowattMyBoardView {
  readonly configured: boolean;
  readonly actor: string | null;
  readonly inProgress: ExowattMyBoardList<ExowattMyBoardIssueRow>;
  readonly needsMe: ExowattMyBoardList<ExowattMyBoardNeedsMeRow>;
  /** Unread rows that are informational only (not in EXOWATT_NEEDS_ME_TYPES). */
  readonly fyiCount: number;
}

const parseIso = (value: string | null): number | null => {
  if (value === null) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
};

export function issueLabel(issue: Pick<ExowattFeadsIssue, "boardId" | "title" | "id">): string {
  const title = issue.title.trim() || issue.id;
  return issue.boardId ? `${issue.boardId} · ${title}` : title;
}

export function buildInProgressRow(
  issue: ExowattFeadsIssue,
  now: number,
  baseUrl: string,
): ExowattMyBoardIssueRow {
  const updatedAt = parseIso(issue.updatedAt) ?? parseIso(issue.createdAt);
  const age = formatAgentwatchRelative(updatedAt, now);
  return {
    id: issue.id,
    boardId: issue.boardId,
    title: issue.title.trim() || issue.id,
    label: issueLabel(issue),
    updatedAt,
    ageLabel: age === null ? null : `updated ${age}`,
    blocked: issue.blockedBy.length > 0,
    url: exowattFeadsIssueUrl(baseUrl, issue.id),
  };
}

/** Stalest first: the bead nobody has touched longest is the one to look at. */
export function sortInProgressRows(
  rows: ReadonlyArray<ExowattMyBoardIssueRow>,
): ReadonlyArray<ExowattMyBoardIssueRow> {
  return rows.slice().sort((a, b) => {
    const delta =
      (a.updatedAt ?? Number.POSITIVE_INFINITY) - (b.updatedAt ?? Number.POSITIVE_INFINITY);
    if (delta !== 0) return delta;
    return a.id.localeCompare(b.id);
  });
}

/** Where a notification row opens: feads' own fragment when it sends one, else the bead. */
export function notificationUrl(
  notification: Pick<ExowattFeadsNotification, "url" | "issueId">,
  baseUrl: string,
): string | null {
  const origin = baseUrl.replace(/\/+$/, "");
  const url = notification.url?.trim();
  if (url) {
    if (/^https?:\/\//i.test(url)) return url;
    return `${origin}/${url.replace(/^\/+/, "")}`;
  }
  return notification.issueId ? exowattFeadsIssueUrl(origin, notification.issueId) : null;
}

export function isNeedsMeNotification(notification: ExowattFeadsNotification): boolean {
  return EXOWATT_NEEDS_ME_TYPES.has(notification.type) && notification.handledAt === null;
}

export function buildNeedsMeRow(
  notification: ExowattFeadsNotification,
  now: number,
  baseUrl: string,
): ExowattMyBoardNeedsMeRow {
  const createdAt = parseIso(notification.createdAt);
  return {
    id: notification.id,
    type: notification.type,
    typeLabel: EXOWATT_NEEDS_ME_TYPE_LABELS[notification.type],
    actor: notification.actor,
    issueId: notification.issueId,
    issueTitle: notification.issueTitle,
    snippet: notification.snippet,
    createdAt,
    ageLabel: formatAgentwatchRelative(createdAt, now),
    url: notificationUrl(notification, baseUrl),
  };
}

/** Newest first: the latest ask is usually the one still open. */
export function sortNeedsMeRows(
  rows: ReadonlyArray<ExowattMyBoardNeedsMeRow>,
): ReadonlyArray<ExowattMyBoardNeedsMeRow> {
  return rows.slice().sort((a, b) => {
    const delta =
      (b.createdAt ?? Number.NEGATIVE_INFINITY) - (a.createdAt ?? Number.NEGATIVE_INFINITY);
    if (delta !== 0) return delta;
    return a.id.localeCompare(b.id);
  });
}

function listState(
  snapshot: {
    readonly available: boolean;
    readonly fetchedAt: string | null;
  } | null,
): ExowattMyBoardListState {
  if (snapshot === null) return "waiting";
  if (!snapshot.available) return "unavailable";
  return snapshot.fetchedAt === null ? "waiting" : "ready";
}

export function buildMyBoardView(input: {
  readonly status: ExowattFeadsStatus | null;
  readonly issues: ExowattFeadsMyIssuesSnapshot | null;
  readonly inbox: ExowattFeadsInboxSnapshot | null;
  readonly now: number;
  /** Notification ids acknowledged locally and not yet confirmed by a poll. */
  readonly hiddenNotificationIds?: ReadonlySet<string>;
}): ExowattMyBoardView {
  const { status, issues, inbox, now } = input;
  const hidden = input.hiddenNotificationIds ?? new Set<string>();

  if (status === null || !status.configured) {
    return {
      configured: false,
      actor: null,
      inProgress: { state: "waiting", rows: [], error: null },
      needsMe: { state: "waiting", rows: [], error: null },
      fyiCount: 0,
    };
  }

  const baseUrl = status.baseUrl;
  const inProgressState = listState(issues);
  const inProgress: ExowattMyBoardList<ExowattMyBoardIssueRow> = {
    state: inProgressState,
    rows:
      issues === null
        ? []
        : sortInProgressRows(
            issues.issues
              .filter((issue) => issue.status === "in_progress")
              .map((issue) => buildInProgressRow(issue, now, baseUrl)),
          ),
    error: issues?.error ?? (inProgressState === "waiting" ? status.lastError : null),
  };

  const needsMeState = listState(inbox);
  const visible = inbox === null ? [] : inbox.notifications.filter((n) => !hidden.has(n.id));
  const asks = visible.filter(isNeedsMeNotification);
  const needsMe: ExowattMyBoardList<ExowattMyBoardNeedsMeRow> = {
    state: needsMeState,
    rows: sortNeedsMeRows(asks.map((n) => buildNeedsMeRow(n, now, baseUrl))),
    error: inbox?.error ?? (needsMeState === "waiting" ? status.lastError : null),
  };

  return {
    configured: true,
    actor: status.actor ?? issues?.actor ?? inbox?.actor ?? null,
    inProgress,
    needsMe,
    fyiCount: visible.length - asks.length,
  };
}
