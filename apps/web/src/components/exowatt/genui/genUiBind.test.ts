import type { ExowattThreadSignal } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { metricValue, resolveRows, threadLane } from "./genUiBind";
import { formMessage, sandboxDocument } from "./GenUiWidgets";

const signal = (id: string, threadId: string, lane: ExowattThreadSignal["lane"], title: string) =>
  ({
    id,
    threadId,
    lane,
    title,
    detail: null,
    links: [],
    ui: null,
    createdAt: "2026-10-25T00:00:00.000Z",
    ackedAt: null,
  }) as unknown as ExowattThreadSignal;

const thread = (id: string, title: string, extra: object = {}) =>
  ({
    id,
    title,
    latestRun: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    ...extra,
  }) as never;

const threads = [
  thread("t1", "Verizon"),
  thread("t2", "Scrawl", { latestRun: { status: "failed" } }),
];
const context = {
  findThread: (id: string | undefined) => threads.find((t: { id: string }) => t.id === id) ?? null,
  signals: [signal("s1", "t1", "yellow", "Tap Allow"), signal("s2", "t1", "green", "Signed in")],
};

describe("resolveRows", () => {
  it("fills a bound thread from its newest signal and picks a default action", () => {
    const [row] = resolveRows([{ $thread: "t1" }], context);
    expect(row).toMatchObject({
      title: "Verizon",
      lane: "green",
      snippet: "Signed in",
      threadId: "t1",
    });
    expect(row?.actions?.[0]?.action).toBe("settle_thread");
    const [failed] = resolveRows([{ $thread: "t2", title: "Game" }], context);
    expect(failed).toMatchObject({ title: "Game", lane: "red" });
    expect(failed?.actions?.[0]?.action).toBe("restart_thread");
  });

  it("turns a signal query into one row per open signal, newest first", () => {
    const rows = resolveRows({ $signals: { lane: "yellow" } }, context);
    expect(rows.map((row) => row.title)).toEqual(["Tap Allow"]);
    expect(rows[0]?.detail).toBe("Verizon");
    expect(rows[0]?.actions?.[0]).toMatchObject({ action: "quick_prompt", primary: true });
    expect(resolveRows([{ title: "Plain" }], context)).toEqual([{ title: "Plain" }]);
  });

  it("counts signals for a bound metric", () => {
    expect(metricValue({ $signals: {} }, context.signals)).toBe("2");
    expect(metricValue(7, context.signals)).toBe("7");
    expect(threadLane(null, null)).toBe("neutral");
  });
});

describe("formMessage", () => {
  const form = {
    threadId: "t1",
    title: "Booking",
    fields: [
      { name: "day", label: "Day", kind: "select" as const },
      { name: "ok", label: "Confirm", kind: "toggle" as const },
    ],
  };
  it("writes label lines, or fills the template", () => {
    expect(formMessage(form, { day: "Sat", ok: true })).toBe("Booking:\nDay: Sat\nConfirm: yes");
    expect(formMessage({ ...form, template: "Book {day} ({ok})" }, { day: "Sun", ok: false })).toBe(
      "Book Sun (no)",
    );
  });
});

describe("sandboxDocument", () => {
  it("locks the frame down to inline code with no network", () => {
    const doc = sandboxDocument("<p>hi</p>", "--fg:#fff;");
    expect(doc).toContain("default-src 'none'");
    expect(doc).not.toContain("connect-src");
    expect(doc).toContain("<p>hi</p>");
  });
});
