import { describe, expect, it } from "vite-plus/test";

import { heldRunsOvertakenBy, queuedRunsInDeliveryOrder } from "./QueuedRunOrder.ts";

describe("queued run delivery order", () => {
  it("keeps automatic completion delivery ahead of visible queued messages", () => {
    const projection = {
      messages: [
        { id: "message:visible-first" },
        {
          id: "message:automatic",
          delegatedCompletion: {
            generation: 1,
            parentRunId: "run:parent",
            taskIds: ["task:child"],
          },
        },
        { id: "message:visible-second" },
      ],
      runs: [
        {
          id: "run:visible-first",
          ordinal: 2,
          queuePosition: 1,
          status: "queued",
          userMessageId: "message:visible-first",
        },
        {
          id: "run:automatic",
          ordinal: 4,
          queuePosition: 3,
          status: "queued",
          userMessageId: "message:automatic",
        },
        {
          id: "run:visible-second",
          ordinal: 3,
          queuePosition: 2,
          status: "queued",
          userMessageId: "message:visible-second",
        },
      ],
    } as never;

    expect(queuedRunsInDeliveryOrder(projection).map((run) => run.id)).toEqual([
      "run:automatic",
      "run:visible-first",
      "run:visible-second",
    ]);
  });
});

describe("held runs overtaken by a newer run", () => {
  const projectionWith = (
    ended: { readonly status: string; readonly message?: Record<string, unknown> },
    heldOrdinal = 2,
  ) =>
    ({
      messages: [
        { id: "message:held" },
        { id: "message:newer", ...ended.message },
        { id: "message:held-behind" },
      ],
      runs: [
        {
          id: "run:held",
          ordinal: heldOrdinal,
          status: "queued",
          queueHeld: true,
          userMessageId: "message:held",
        },
        { id: "run:newer", ordinal: 3, status: ended.status, userMessageId: "message:newer" },
        {
          id: "run:held-behind",
          ordinal: 4,
          status: "queued",
          queueHeld: true,
          userMessageId: "message:held-behind",
        },
      ],
    }) as never;

  it("releases every held run once a newer message completes", () => {
    expect(
      heldRunsOvertakenBy(projectionWith({ status: "completed" }), "run:newer" as never).map(
        (run) => run.id,
      ),
    ).toEqual(["run:held", "run:held-behind"]);
  });

  it.each(["interrupted", "failed", "cancelled", "running"])(
    "keeps the hold when the newer run ended %s",
    (status) => {
      expect(heldRunsOvertakenBy(projectionWith({ status }), "run:newer" as never)).toEqual([]);
    },
  );

  it.each([
    ["a notification", { notification: { kind: "wake" } }],
    ["a delegated completion", { delegatedCompletion: { generation: 1 } }],
    ["a scheduled task", { scheduledTaskId: "scheduled-task:nightly" }],
  ])("keeps the hold when the newer run delivered %s", (_label, message) => {
    expect(
      heldRunsOvertakenBy(projectionWith({ status: "completed", message }), "run:newer" as never),
    ).toEqual([]);
  });

  it("keeps the hold when only newer messages are held", () => {
    expect(
      heldRunsOvertakenBy(projectionWith({ status: "completed" }, 5), "run:newer" as never),
    ).toEqual([]);
  });
});
