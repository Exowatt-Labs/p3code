import type {
  AgentPanelModel,
  RuntimeSubagent,
} from "@t3tools/client-runtime/state/subagentRuntime";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { AgentsPanel } from "./AgentsPanel";

function directAgent(overrides: Partial<RuntimeSubagent>): RuntimeSubagent {
  return {
    id: "agent-1",
    kind: "subagent",
    icon: "code-2",
    title: "campus_web",
    role: null,
    model: null,
    effort: null,
    status: "idle",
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
    completedAt: "2026-09-01T18:05:00.000Z",
    updatedAt: "2026-09-01T18:05:00.000Z",
    ...overrides,
  };
}

function panelModel(directAgents: ReadonlyArray<RuntimeSubagent>): AgentPanelModel {
  return {
    workflows: [],
    directAgents,
    runningCount: directAgents.filter((agent) => agent.status === "running").length,
    waitingCount: 0,
    idleCount: directAgents.filter((agent) => agent.status === "idle").length,
    settledCount: 0,
    totalTokens: 0,
    hasAgents: directAgents.length > 0,
    liveCount: 0,
  };
}

describe("AgentsPanel", () => {
  it("renders a laid-out status light on every direct-spawn row", () => {
    const html = renderToStaticMarkup(
      <AgentsPanel
        model={panelModel([
          directAgent({ id: "a", status: "idle" }),
          directAgent({ id: "b", status: "running", completedAt: null }),
        ])}
      />,
    );

    const dots = html.match(/aria-label="Status: [^"]+"[^>]*class="([^"]*)"/g) ?? [];
    expect(dots).toHaveLength(2);
    // An empty inline span ignores width/height, so the dot must be block-level
    // to occupy its size-2.5 box inside the absolutely positioned icon badge.
    for (const dot of dots) {
      expect(dot).toMatch(/class="[^"]*\bblock\b/);
      expect(dot).toMatch(/class="[^"]*\bsize-2\.5\b/);
    }
    expect(html).toContain("Status: Idle · resumable");
    expect(html).toContain("Status: Running");
  });
});
