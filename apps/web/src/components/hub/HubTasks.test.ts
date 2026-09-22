import { EventId, TurnId, type OrchestrationThreadActivity } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { hubTaskStack } from "./HubTasks";

function plan(
  id: string,
  createdAt: string,
  steps: Array<{ step: string; status: string }>,
): OrchestrationThreadActivity {
  return {
    id: EventId.make(id),
    createdAt,
    kind: "turn.plan.updated",
    summary: "Plan updated",
    tone: "tool",
    payload: { plan: steps },
    turnId: TurnId.make("turn-1"),
  };
}

describe("hubTaskStack", () => {
  it("puts in-progress first, then completed newest-first, then pending", () => {
    const activities = [
      plan("p1", "2026-01-01T00:00:01.000Z", [
        { step: "A", status: "completed" },
        { step: "B", status: "inProgress" },
        { step: "C", status: "pending" },
        { step: "D", status: "pending" },
      ]),
      plan("p2", "2026-01-01T00:00:02.000Z", [
        { step: "A", status: "completed" },
        { step: "B", status: "completed" },
        { step: "C", status: "inProgress" },
        { step: "D", status: "pending" },
      ]),
    ];
    expect(hubTaskStack(activities, TurnId.make("turn-1")).map((t) => t.step)).toEqual([
      "C",
      "B",
      "A",
      "D",
    ]);
    expect(hubTaskStack([], null)).toEqual([]);
  });
});
