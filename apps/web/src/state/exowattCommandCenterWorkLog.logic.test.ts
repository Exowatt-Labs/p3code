import { EventId, ThreadId, type OrchestrationThreadActivity } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  deriveCommandCenterWorkLog,
  isCommandCenterWorkLogKind,
} from "./exowattCommandCenterWorkLog.logic";

const NOW = Date.parse("2026-09-03T18:00:00.000Z");
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

function activity(
  kind: string,
  payload: unknown,
  overrides: Partial<Pick<OrchestrationThreadActivity, "createdAt" | "sequence" | "tone">> = {},
): OrchestrationThreadActivity {
  return {
    id: EventId.make(`${kind}:${overrides.sequence ?? overrides.createdAt ?? "0"}`),
    tone: overrides.tone ?? "info",
    kind,
    summary: kind,
    payload,
    turnId: null,
    createdAt: overrides.createdAt ?? iso(0),
    ...(overrides.sequence === undefined ? {} : { sequence: overrides.sequence }),
  };
}

const target = (id: string) => ({ targetThreadId: id, targetTitle: `Thread ${id}` });

describe("deriveCommandCenterWorkLog", () => {
  it("keeps only command-center rows with a well-formed payload, in event order", () => {
    const log = deriveCommandCenterWorkLog([
      activity("command-center.forwarded", target("b"), { sequence: 3 }),
      activity("tool.completed", { toolName: "mcp_p3_thread_forward" }, { sequence: 2 }),
      activity("command-center.dispatched", target("a"), { sequence: 1 }),
      activity("command-center.dispatched", { nonsense: true }, { sequence: 4 }),
      activity("command-center.listen.ended", target("a"), { sequence: 5, tone: "error" }),
    ]);
    expect(log.map((entry) => [entry.kind, entry.payload.targetThreadId, entry.tone])).toEqual([
      ["command-center.dispatched", "a", "info"],
      ["command-center.forwarded", "b", "info"],
      ["command-center.listen.ended", "a", "error"],
    ]);
    expect(isCommandCenterWorkLogKind("command-center.listen.started")).toBe(true);
    expect(isCommandCenterWorkLogKind("task.completed")).toBe(false);
  });
});
