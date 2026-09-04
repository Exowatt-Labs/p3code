import type {
  ExowattFeadsInboxSnapshot,
  ExowattFeadsIssue,
  ExowattFeadsMyIssuesSnapshot,
  ExowattFeadsNotification,
  ExowattFeadsStatus,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildInProgressRow,
  buildMyBoardView,
  buildNeedsMeRow,
  isNeedsMeNotification,
  notificationUrl,
  sortInProgressRows,
  sortNeedsMeRows,
} from "./exowattFeadsMyBoard.logic";

const NOW = Date.parse("2026-09-04T20:00:00.000Z");
const isoAgo = (ms: number) => new Date(NOW - ms).toISOString();
const BASE = "https://feads.apps.exowatt.com";

const status = (overrides: Partial<ExowattFeadsStatus> = {}): ExowattFeadsStatus => ({
  configured: true,
  baseUrl: BASE,
  actor: "collin-cursor-exowatt2",
  defaultBoard: null,
  lastPollAt: new Date(NOW).toISOString(),
  lastError: null,
  tokenSource: "settings",
  ...overrides,
});

const issue = (overrides: Partial<ExowattFeadsIssue> & { id: string }): ExowattFeadsIssue => ({
  title: `Bead ${overrides.id}`,
  status: "in_progress",
  issueType: "task",
  priority: 2,
  assignee: "collin-cursor-exowatt2",
  labels: [],
  boardId: "forca",
  boardName: "Forca",
  createdAt: isoAgo(86_400_000),
  updatedAt: isoAgo(3_600_000),
  closedAt: null,
  blockedBy: [],
  ...overrides,
});

const notification = (
  overrides: Partial<ExowattFeadsNotification> & { id: string },
): ExowattFeadsNotification => ({
  boardId: "forca",
  type: "mention",
  issueId: "forca-px1",
  issueTitle: "P5 connectors",
  actor: "tim-phi",
  snippet: "@collin which URL?",
  relatedIssue: null,
  createdAt: isoAgo(600_000),
  readAt: null,
  handledAt: null,
  url: "#/issues?issue=forca-px1",
  ...overrides,
});

const issuesSnapshot = (
  issues: ReadonlyArray<ExowattFeadsIssue>,
  overrides: Partial<ExowattFeadsMyIssuesSnapshot> = {},
): ExowattFeadsMyIssuesSnapshot => ({
  available: true,
  fetchedAt: new Date(NOW).toISOString(),
  error: null,
  actor: "collin-cursor-exowatt2",
  issues,
  ...overrides,
});

const inboxSnapshot = (
  notifications: ReadonlyArray<ExowattFeadsNotification>,
  overrides: Partial<ExowattFeadsInboxSnapshot> = {},
): ExowattFeadsInboxSnapshot => ({
  available: true,
  fetchedAt: new Date(NOW).toISOString(),
  error: null,
  actor: "collin-cursor-exowatt2",
  notifications,
  unreadCount: notifications.length,
  ...overrides,
});

describe("in-progress rows", () => {
  it("labels board · title, ages by updated_at, links to the dashboard", () => {
    const row = buildInProgressRow(
      issue({ id: "forca-8v0", title: " P1 card ", blockedBy: ["forca-uzx"] }),
      NOW,
      `${BASE}/`,
    );
    expect(row).toMatchObject({
      id: "forca-8v0",
      title: "P1 card",
      label: "forca · P1 card",
      ageLabel: "updated 1h ago",
      blocked: true,
      url: `${BASE}/#/issues?issue=forca-8v0`,
    });
  });

  it("falls back to created_at for age and to the id for a blank title", () => {
    const row = buildInProgressRow(
      issue({
        id: "x",
        title: "  ",
        boardId: null,
        updatedAt: null,
        createdAt: isoAgo(2 * 86_400_000),
      }),
      NOW,
      BASE,
    );
    expect(row.label).toBe("x");
    expect(row.ageLabel).toBe("updated 2d ago");
    const none = buildInProgressRow(
      issue({ id: "y", updatedAt: null, createdAt: null }),
      NOW,
      BASE,
    );
    expect(none.ageLabel).toBeNull();
  });

  it("sorts stalest first, unknown ages last, ties by id", () => {
    const rows = [
      buildInProgressRow(issue({ id: "b", updatedAt: isoAgo(60_000) }), NOW, BASE),
      buildInProgressRow(issue({ id: "a", updatedAt: isoAgo(3 * 3_600_000) }), NOW, BASE),
      buildInProgressRow(issue({ id: "z", updatedAt: null, createdAt: null }), NOW, BASE),
      buildInProgressRow(issue({ id: "c", updatedAt: isoAgo(3 * 3_600_000) }), NOW, BASE),
    ];
    expect(sortInProgressRows(rows).map((row) => row.id)).toEqual(["a", "c", "b", "z"]);
  });
});

describe("needs-me rows", () => {
  it("keeps only unhandled asks", () => {
    expect(isNeedsMeNotification(notification({ id: "1", type: "mention" }))).toBe(true);
    expect(isNeedsMeNotification(notification({ id: "2", type: "assigned" }))).toBe(true);
    expect(isNeedsMeNotification(notification({ id: "3", type: "comment_on_owned" }))).toBe(true);
    expect(isNeedsMeNotification(notification({ id: "4", type: "dependency_completed" }))).toBe(
      true,
    );
    expect(isNeedsMeNotification(notification({ id: "5", type: "update_on_commented" }))).toBe(
      false,
    );
    expect(isNeedsMeNotification(notification({ id: "6", type: "other" }))).toBe(false);
    expect(
      isNeedsMeNotification(notification({ id: "7", type: "mention", handledAt: isoAgo(1) })),
    ).toBe(false);
  });

  it("resolves the link from feads' fragment, an absolute URL, or the bead", () => {
    expect(notificationUrl({ url: "#/issues?issue=ia-38y", issueId: "ia-38y" }, `${BASE}/`)).toBe(
      `${BASE}/#/issues?issue=ia-38y`,
    );
    expect(notificationUrl({ url: "/#/inbox", issueId: null }, BASE)).toBe(`${BASE}/#/inbox`);
    expect(notificationUrl({ url: "https://elsewhere/x", issueId: "a" }, BASE)).toBe(
      "https://elsewhere/x",
    );
    expect(notificationUrl({ url: "", issueId: "forca-1" }, BASE)).toBe(
      `${BASE}/#/issues?issue=forca-1`,
    );
    expect(notificationUrl({ url: null, issueId: null }, BASE)).toBeNull();
  });

  it("builds a row with a human type label and age", () => {
    const row = buildNeedsMeRow(
      notification({ id: "n1", type: "assigned", actor: null }),
      NOW,
      BASE,
    );
    expect(row).toMatchObject({
      id: "n1",
      typeLabel: "assigned to you",
      actor: null,
      issueTitle: "P5 connectors",
      ageLabel: "10m ago",
      url: `${BASE}/#/issues?issue=forca-px1`,
    });
  });

  it("sorts newest first", () => {
    const rows = [
      buildNeedsMeRow(notification({ id: "old", createdAt: isoAgo(3_600_000) }), NOW, BASE),
      buildNeedsMeRow(notification({ id: "new", createdAt: isoAgo(1_000) }), NOW, BASE),
      buildNeedsMeRow(notification({ id: "undated", createdAt: null }), NOW, BASE),
    ];
    expect(sortNeedsMeRows(rows).map((row) => row.id)).toEqual(["new", "old", "undated"]);
  });
});

describe("buildMyBoardView", () => {
  it("is unconfigured without a token", () => {
    const view = buildMyBoardView({ status: null, issues: null, inbox: null, now: NOW });
    expect(view.configured).toBe(false);
    expect(view.inProgress.rows).toEqual([]);
    expect(
      buildMyBoardView({
        status: status({ configured: false, tokenSource: "none" }),
        issues: issuesSnapshot([issue({ id: "a" })]),
        inbox: null,
        now: NOW,
      }).configured,
    ).toBe(false);
  });

  it("marks each list unavailable, waiting or ready on its own", () => {
    const view = buildMyBoardView({
      status: status(),
      issues: issuesSnapshot([], { available: false }),
      inbox: inboxSnapshot([notification({ id: "n1" })]),
      now: NOW,
    });
    expect(view.inProgress.state).toBe("unavailable");
    expect(view.needsMe.state).toBe("ready");
    expect(view.needsMe.rows).toHaveLength(1);

    const waiting = buildMyBoardView({
      status: status({ lastError: "not_identified" }),
      issues: null,
      inbox: inboxSnapshot([], { fetchedAt: null }),
      now: NOW,
    });
    expect(waiting.inProgress).toMatchObject({ state: "waiting", error: "not_identified" });
    expect(waiting.needsMe).toMatchObject({ state: "waiting", error: "not_identified" });
  });

  it("filters to in_progress beads, asks only, hides locally acked rows, counts FYI", () => {
    const view = buildMyBoardView({
      status: status(),
      issues: issuesSnapshot([
        issue({ id: "forca-1", updatedAt: isoAgo(60_000) }),
        issue({ id: "forca-2", updatedAt: isoAgo(7_200_000) }),
        issue({ id: "forca-3", status: "open" }),
      ]),
      inbox: inboxSnapshot([
        notification({ id: "ask-1", type: "mention", createdAt: isoAgo(60_000) }),
        notification({ id: "ask-2", type: "assigned", createdAt: isoAgo(30_000) }),
        notification({ id: "acked", type: "mention", createdAt: isoAgo(10_000) }),
        notification({ id: "fyi-1", type: "update_on_commented" }),
        notification({ id: "fyi-2", type: "other" }),
      ]),
      now: NOW,
      hiddenNotificationIds: new Set(["acked"]),
    });
    expect(view.configured).toBe(true);
    expect(view.actor).toBe("collin-cursor-exowatt2");
    expect(view.inProgress.state).toBe("ready");
    expect(view.inProgress.rows.map((row) => row.id)).toEqual(["forca-2", "forca-1"]);
    expect(view.needsMe.rows.map((row) => row.id)).toEqual(["ask-2", "ask-1"]);
    expect(view.fyiCount).toBe(2);
  });

  it("keeps stale rows and surfaces the error beside them", () => {
    const view = buildMyBoardView({
      status: status(),
      issues: issuesSnapshot([issue({ id: "a" })], { error: "http_503" }),
      inbox: inboxSnapshot([notification({ id: "n" })], { error: "http_503" }),
      now: NOW,
    });
    expect(view.inProgress).toMatchObject({ state: "ready", error: "http_503" });
    expect(view.inProgress.rows).toHaveLength(1);
    expect(view.needsMe).toMatchObject({ state: "ready", error: "http_503" });
  });

  it("takes the actor from a feed when the status has not resolved one yet", () => {
    const view = buildMyBoardView({
      status: status({ actor: null }),
      issues: null,
      inbox: inboxSnapshot([], { actor: "from-inbox" }),
      now: NOW,
    });
    expect(view.actor).toBe("from-inbox");
  });
});
