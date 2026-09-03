import type { RuntimeSubagent } from "@t3tools/client-runtime/state/subagentRuntime";
import type { OrchestrationThreadActivity } from "@t3tools/contracts";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const testState = vi.hoisted(() => ({
  query: {
    data: null as null | {
      entries: Array<{ sequence: number; activity: unknown }>;
      nextBefore: number | null;
    },
    error: null as string | null,
    isPending: false,
    refresh: () => {},
  },
}));

vi.mock("~/state/query", () => ({
  useEnvironmentQuery: () => testState.query,
}));
vi.mock("~/state/orchestration", () => ({
  orchestrationEnvironment: { subagentHistory: () => ({}) },
}));
// Base UI dialog parts need a live root; the body is what this suite exercises.
vi.mock("~/components/ui/dialog", () => {
  const passthrough = (tag: string) =>
    function Part({ children }: { children?: React.ReactNode }) {
      return React.createElement(tag, null, children);
    };
  return {
    Dialog: passthrough("div"),
    DialogPopup: passthrough("div"),
    DialogHeader: passthrough("header"),
    DialogTitle: passthrough("h2"),
    DialogDescription: passthrough("p"),
  };
});

import { AgentsPanel } from "./AgentsPanel";
import { SubagentHistoryBody } from "./SubagentHistoryDialog";

function agent(overrides: Partial<RuntimeSubagent> = {}): RuntimeSubagent {
  return {
    id: "agent-1",
    kind: "subagent",
    icon: "code-2",
    title: "campus_web",
    role: null,
    model: "gpt-5.6-sol",
    effort: "high",
    status: "running",
    activationCount: 1,
    usage: null,
    progress: null,
    lastToolName: null,
    result: null,
    error: null,
    outputFile: null,
    parentAgentId: null,
    agentIndex: null,
    phaseIndex: null,
    phaseTitle: null,
    attempt: null,
    workflowName: null,
    phases: [],
    runHandles: null,
    monitorTargetThreadId: null,
    recentActivity: [],
    firstSeenAt: "2026-09-01T18:00:00.000Z",
    startedAt: "2026-09-01T18:00:00.000Z",
    completedAt: null,
    updatedAt: "2026-09-01T18:05:00.000Z",
    ...overrides,
  };
}

function activity(
  id: string,
  kind: string,
  payload: Record<string, unknown>,
  createdAt: string,
): OrchestrationThreadActivity {
  return {
    id,
    tone: "info",
    kind,
    summary: kind,
    payload,
    turnId: null,
    createdAt,
  } as unknown as OrchestrationThreadActivity;
}

const env = { environmentId: "env-1" as never, threadId: "thread-1" as never };

describe("SubagentHistoryDialog", () => {
  beforeEach(() => {
    testState.query.data = null;
    testState.query.error = null;
    testState.query.isPending = false;
  });

  it("agent rows are buttons that announce the history dialog", () => {
    const html = renderToStaticMarkup(
      <AgentsPanel
        model={{
          workflows: [],
          directAgents: [agent()],
          runningCount: 1,
          waitingCount: 0,
          idleCount: 0,
          settledCount: 0,
          totalTokens: 0,
          hasAgents: true,
          liveCount: 1,
        }}
        {...env}
        provider="codex"
      />,
    );
    expect(html).toMatch(
      /<button[^>]*aria-label="Open campus_web history"[^>]*aria-haspopup="dialog"/,
    );
  });

  it("renders the persisted page merged with live rows, chronologically, with telemetry gaps labelled", () => {
    testState.query.data = {
      nextBefore: 41,
      entries: [
        {
          sequence: 42,
          activity: activity(
            "task-progress:thread-1:agent-1",
            "task.progress",
            {
              taskId: "agent-1",
              summary: "reasoning",
              reasoningSummary: "Read the failing test first",
              typedUsage: { totalTokens: 900, inputTokens: 700, outputTokens: 200 },
            },
            "2026-09-01T18:01:00.000Z",
          ),
        },
      ],
    };
    const live = [
      // Same row id, later tick: the projection replaced it in place.
      activity(
        "task-progress:thread-1:agent-1",
        "task.progress",
        { taskId: "agent-1", summary: "assistant message", messageText: "Fixed the import." },
        "2026-09-01T18:02:00.000Z",
      ),
      activity(
        "task-progress:thread-1:agent-2",
        "task.progress",
        { taskId: "agent-2", summary: "not this agent" },
        "2026-09-01T18:02:30.000Z",
      ),
    ];
    const html = renderToStaticMarkup(
      <SubagentHistoryBody agent={agent()} {...env} provider="claude" activities={live} />,
    );

    const order = ["Read the failing test first", "Fixed the import."].map((text) =>
      html.indexOf(text),
    );
    expect(order.every((index) => index >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(html).not.toContain("not this agent");
    expect(html).toContain("Load earlier");
    expect(html).toContain("History (5)");
    // Claude-shaped usage: total present, reasoning tokens absent → explicit gap, not 0.
    expect(html).toContain("900");
    expect(html).toContain("not reported by claude");
    expect(html).toContain("never exposed or reconstructed");
  });

  it("shows loading, empty, and error states", () => {
    testState.query.isPending = true;
    expect(
      renderToStaticMarkup(
        <SubagentHistoryBody agent={agent()} {...env} provider={null} activities={[]} />,
      ),
    ).toContain("Loading history…");

    testState.query.isPending = false;
    testState.query.data = { entries: [], nextBefore: null };
    const empty = renderToStaticMarkup(
      <SubagentHistoryBody agent={agent()} {...env} provider={null} activities={[]} />,
    );
    expect(empty).toContain("Nothing recorded for this agent yet");
    expect(empty).not.toContain("Load earlier");

    testState.query.error = "socket closed";
    const failed = renderToStaticMarkup(
      <SubagentHistoryBody agent={agent()} {...env} provider={null} activities={[]} />,
    );
    expect(failed).toContain("Could not load history: socket closed");
    expect(failed).toContain("Retry");
  });
});
