import { MessageId, ThreadId, type OrchestrationMessage } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  EXOWATT_THREAD_ICON_BACKFILL_LIMIT,
  exowattThreadIconBackfillCandidates,
  exowattThreadIconSelection,
  exowattThreadNeedsIcon,
  type ExowattThreadIconThread,
} from "./exowattThreadIcon.ts";

const now = "2026-09-01T00:00:00.000Z";

function message(role: OrchestrationMessage["role"], text: string): OrchestrationMessage {
  return {
    id: MessageId.make(`${role}-${text.slice(0, 8)}`),
    role,
    text,
    turnId: null,
    streaming: false,
    createdAt: now,
    updatedAt: now,
  };
}

function thread(overrides: Partial<ExowattThreadIconThread> = {}): ExowattThreadIconThread {
  return {
    id: ThreadId.make("thread-1"),
    title: "New thread",
    messages: [],
    icon: null,
    deletedAt: null,
    archivedAt: null,
    updatedAt: now,
    ...overrides,
  };
}

describe("exowattThreadNeedsIcon", () => {
  it("waits for the first user prompt", () => {
    expect(exowattThreadNeedsIcon(thread())).toBe(false);
    expect(exowattThreadNeedsIcon(thread({ messages: [message("assistant", "hi")] }))).toBe(false);
    expect(exowattThreadNeedsIcon(thread({ messages: [message("user", "Fix login")] }))).toBe(true);
  });

  it("never re-selects once an icon is stored and skips deleted threads", () => {
    expect(
      exowattThreadNeedsIcon(thread({ icon: "bug", messages: [message("user", "Fix login")] })),
    ).toBe(false);
    expect(
      exowattThreadNeedsIcon(thread({ deletedAt: now, messages: [message("user", "Fix login")] })),
    ).toBe(false);
  });
});

describe("exowattThreadIconSelection", () => {
  it("uses the first prompt line as the title while the thread is still untitled", () => {
    const selection = exowattThreadIconSelection(
      thread({ messages: [message("user", "Add a caching layer\n\nUse redis if possible.")] }),
      "Widgets",
    );
    expect(selection).toMatchObject({
      title: "Add a caching layer",
      description: "Add a caching layer\n\nUse redis if possible.",
    });
    expect(selection?.parentContext).toContain("Project: Widgets");
    expect(selection?.parentContext).toContain("not a subagent");
  });

  it("prefers the generated title once one exists and derives the same semantic fallback", () => {
    const selection = exowattThreadIconSelection(
      thread({
        title: "Harden authentication",
        messages: [message("user", "Look at the login flow")],
      }),
      undefined,
    );
    expect(selection?.title).toBe("Harden authentication");
    expect(selection?.fallbackIcon).toBe("shield-check");
    expect(selection?.parentContext.startsWith("Project:")).toBe(false);
  });

  it("returns nothing without a user prompt", () => {
    expect(exowattThreadIconSelection(thread(), "Widgets")).toBeUndefined();
  });
});

describe("exowattThreadIconBackfillCandidates", () => {
  it("orders live, recently touched threads first and caps the batch", () => {
    const candidates = Array.from({ length: EXOWATT_THREAD_ICON_BACKFILL_LIMIT + 5 }, (_, index) =>
      thread({
        id: ThreadId.make(`thread-${index}`),
        messages: [message("user", `Task ${index}`)],
        updatedAt: `2026-09-01T00:${String(index % 60).padStart(2, "0")}:00.000Z`,
        archivedAt: index % 7 === 0 ? now : null,
      }),
    );
    const iconed = thread({
      id: ThreadId.make("iconed"),
      icon: "bug",
      messages: [message("user", "Done already")],
    });

    const result = exowattThreadIconBackfillCandidates([...candidates, iconed]);

    expect(result).toHaveLength(EXOWATT_THREAD_ICON_BACKFILL_LIMIT);
    expect(result.some((entry) => entry.id === iconed.id)).toBe(false);
    const firstArchivedIndex = result.findIndex((entry) => entry.archivedAt !== null);
    const lastLiveIndex = result.map((entry) => entry.archivedAt === null).lastIndexOf(true);
    expect(firstArchivedIndex === -1 || firstArchivedIndex > lastLiveIndex).toBe(true);
    const live = result.filter((entry) => entry.archivedAt === null);
    const liveUpdatedAts = live.map((entry) => entry.updatedAt);
    expect(liveUpdatedAts).toEqual(liveUpdatedAts.toSorted((a, b) => b.localeCompare(a)));
  });
});
