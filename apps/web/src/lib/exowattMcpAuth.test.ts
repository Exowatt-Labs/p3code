import { EventId, ThreadId, TurnId, type OrchestrationThreadActivity } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  deriveMcpAuthSnapshot,
  mcpAuthDismissKey,
  mcpLoginCommand,
  promptedMcpAuthSnapshot,
} from "./exowattMcpAuth";

void ThreadId;
void TurnId;

function activity(
  id: string,
  createdAt: string,
  payload: unknown,
  kind = "exowatt.mcp-servers.updated",
): OrchestrationThreadActivity {
  return {
    id: EventId.make(id),
    tone: "info",
    kind,
    summary: "MCP servers updated",
    payload,
    turnId: null,
    createdAt,
  };
}

const INVENTORY = activity("evt-1", "2026-09-21T10:00:00.000Z", {
  harness: "claude",
  source: "session-init",
  partial: false,
  servers: [
    { name: "p3", status: "connected" },
    { name: "claude.ai Gmail", status: "connected" },
    { name: "claude.ai Otter.ai", status: "needs-auth" },
    { name: "claude.ai Super Charles", status: "failed", detail: "HTTP 502" },
  ],
});

describe("deriveMcpAuthSnapshot", () => {
  it("is null without any MCP activity", () => {
    expect(deriveMcpAuthSnapshot([])).toBeNull();
    expect(
      deriveMcpAuthSnapshot([
        activity("x", "2026-09-21T10:00:00.000Z", { a: 1 }, "runtime.warning"),
      ]),
    ).toBeNull();
  });

  it("orders an inventory needs-auth first and remembers its revision", () => {
    const snapshot = deriveMcpAuthSnapshot([INVENTORY]);
    expect(snapshot?.harness).toBe("claude");
    expect(snapshot?.servers.map((row) => [row.name, row.status])).toEqual([
      ["claude.ai Otter.ai", "needs-auth"],
      ["claude.ai Super Charles", "failed"],
      ["claude.ai Gmail", "connected"],
      ["p3", "connected"],
    ]);
    expect(snapshot?.needsAuth.map((row) => row.name)).toEqual(["claude.ai Otter.ai"]);
    expect(snapshot?.revision).toBe("evt-1");
  });

  it("folds a tool-result failure onto the inventory row and bumps the revision", () => {
    const failure = activity("evt-2", "2026-09-21T10:05:00.000Z", {
      harness: "claude",
      source: "tool-result",
      partial: true,
      servers: [
        {
          name: "claude.ai Gmail",
          status: "needs-auth",
          detail: "needs you to sign in again (run /mcp to re-authenticate)",
        },
      ],
    });
    const snapshot = deriveMcpAuthSnapshot([failure, INVENTORY]);
    expect(snapshot?.needsAuth.map((row) => [row.name, row.failedInThread])).toEqual([
      ["claude.ai Gmail", true],
      ["claude.ai Otter.ai", false],
    ]);
    expect(snapshot?.servers).toHaveLength(4);
    expect(snapshot?.revision).toBe("evt-2");
    expect(snapshot?.updatedAt).toBe("2026-09-21T10:05:00.000Z");
  });

  it("keeps the revision when a partial update only reconnects a server", () => {
    const reconnected = activity("evt-3", "2026-09-21T10:06:00.000Z", {
      harness: "claude",
      source: "status-update",
      partial: true,
      servers: [{ name: "claude.ai Otter.ai", status: "connected" }],
    });
    const snapshot = deriveMcpAuthSnapshot([INVENTORY, reconnected]);
    expect(snapshot?.needsAuth).toEqual([]);
    expect(snapshot?.revision).toBe("evt-1");
  });

  it("starts over when a new inventory or another harness reports", () => {
    const codex = activity("evt-4", "2026-09-21T11:00:00.000Z", {
      harness: "codex",
      source: "session-init",
      partial: false,
      servers: [{ name: "linear", status: "needs-auth" }],
    });
    const snapshot = deriveMcpAuthSnapshot([INVENTORY, codex]);
    expect(snapshot?.harness).toBe("codex");
    expect(snapshot?.servers.map((row) => row.name)).toEqual(["linear"]);
    expect(snapshot?.revision).toBe("evt-4");
  });

  it("adds a row for a partial update naming a server the inventory did not", () => {
    const stray = activity("evt-5", "2026-09-21T11:00:00.000Z", {
      harness: "codex",
      source: "status-update",
      partial: true,
      servers: [{ name: "monday", status: "needs-auth" }],
    });
    const snapshot = deriveMcpAuthSnapshot([stray]);
    expect(snapshot?.needsAuth.map((row) => row.name)).toEqual(["monday"]);
  });

  it("ignores malformed rows and unknown harnesses", () => {
    const junk = activity("evt-6", "2026-09-21T11:00:00.000Z", {
      harness: "cursor",
      source: "session-init",
      partial: false,
      servers: [{ name: "x", status: "needs-auth" }],
    });
    const mixed = activity("evt-7", "2026-09-21T11:01:00.000Z", {
      harness: "phi",
      source: "status-probe",
      partial: false,
      servers: [
        { name: "slack", status: "needs-auth" },
        { status: "connected" },
        { name: "odd", status: "?" },
      ],
    });
    const snapshot = deriveMcpAuthSnapshot([junk, mixed]);
    expect(snapshot?.harness).toBe("phi");
    expect(snapshot?.servers.map((row) => row.name)).toEqual(["slack"]);
  });
});

describe("promptedMcpAuthSnapshot", () => {
  it("is null for an inventory of signed-out servers nothing has tried to use", () => {
    expect(promptedMcpAuthSnapshot(null)).toBeNull();
    expect(promptedMcpAuthSnapshot(deriveMcpAuthSnapshot([INVENTORY]))).toBeNull();
  });

  it("keeps only the servers a tool failed on in this thread", () => {
    const failure = activity("evt-2", "2026-09-21T10:05:00.000Z", {
      harness: "claude",
      source: "tool-result",
      partial: true,
      servers: [{ name: "claude.ai Gmail", status: "needs-auth" }],
    });
    const prompted = promptedMcpAuthSnapshot(deriveMcpAuthSnapshot([INVENTORY, failure]));
    expect(prompted?.needsAuth.map((row) => row.name)).toEqual(["claude.ai Gmail"]);
    // The full inventory is still there for anything that wants it.
    expect(prompted?.servers).toHaveLength(4);
    expect(prompted?.revision).toBe("evt-2");
  });
});

describe("mcpLoginCommand", () => {
  it("quotes names with spaces", () => {
    expect(mcpLoginCommand("claude", "claude.ai Gmail")).toBe('claude mcp login "claude.ai Gmail"');
    expect(mcpLoginCommand("codex", "linear")).toBe("codex mcp login linear");
  });
});

describe("mcpAuthDismissKey", () => {
  it("is the same across threads for the same servers and changes when one fails in-thread", () => {
    const row = (name: string, failedInThread = false) => ({
      name,
      status: "needs-auth" as const,
      detail: null,
      failedInThread,
    });
    const base = { harness: "claude" as const, servers: [], revision: "a", updatedAt: "" };
    expect(mcpAuthDismissKey({ ...base, needsAuth: [row("claude.ai Gmail"), row("slack")] })).toBe(
      mcpAuthDismissKey({
        ...base,
        revision: "other-thread",
        needsAuth: [row("slack"), row("claude_ai_gmail")],
      }),
    );
    expect(mcpAuthDismissKey({ ...base, needsAuth: [row("slack", true)] })).not.toBe(
      mcpAuthDismissKey({ ...base, needsAuth: [row("slack")] }),
    );
  });
});
