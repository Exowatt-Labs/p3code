import { describe, expect, it } from "vite-plus/test";

import type { McpAuthSnapshot } from "../../lib/exowattMcpAuth";
import {
  describeMcpConnectResult,
  mcpAuthBannerDescription,
  mcpAuthBannerTitle,
} from "./ComposerMcpAuthBanner";

function snapshot(
  harness: McpAuthSnapshot["harness"],
  needsAuth: ReadonlyArray<{ name: string; failedInThread?: boolean }>,
): McpAuthSnapshot {
  const rows = needsAuth.map((row) => ({
    name: row.name,
    status: "needs-auth" as const,
    detail: null,
    failedInThread: row.failedInThread === true,
  }));
  return { harness, servers: rows, needsAuth: rows, revision: "r", updatedAt: "" };
}

describe("MCP auth banner copy", () => {
  it("names a single server without the claude.ai prefix, counts several", () => {
    expect(mcpAuthBannerTitle(snapshot("claude", [{ name: "claude.ai Gmail" }]))).toBe(
      "Gmail needs sign-in",
    );
    expect(mcpAuthBannerTitle(snapshot("codex", [{ name: "linear" }, { name: "monday" }]))).toBe(
      "2 MCP servers need sign-in",
    );
  });

  it("says what happened when a tool lost its credential mid-thread", () => {
    expect(
      mcpAuthBannerDescription(
        snapshot("claude", [
          { name: "claude.ai Gmail", failedInThread: true },
          { name: "claude.ai Otter.ai" },
        ]),
      ),
    ).toBe(
      "Claude Code lost its credential for Gmail during this thread. Connect signs in again; restart the session to use it.",
    );
    expect(mcpAuthBannerDescription(snapshot("phi", [{ name: "slack" }]))).toBe(
      "Phi started this session without a credential for this server. Connect signs in with the harness's own login.",
    );
  });
});

describe("describeMcpConnectResult", () => {
  it("treats a claude.ai hand-off as pending, a plain success as connected", () => {
    expect(
      describeMcpConnectResult("claude", {
        _tag: "Success",
        value: {
          connected: true,
          error: null,
          authorizationUrl: "https://claude.ai/authorize/x",
          detail: "Finish authorizing in the browser.",
        },
      }),
    ).toEqual({ kind: "handed-off", message: "Finish authorizing in the browser." });
    expect(
      describeMcpConnectResult("claude", {
        _tag: "Success",
        value: { connected: true, error: null, authorizationUrl: null, detail: null },
      }),
    ).toEqual({ kind: "connected", message: null });
    expect(
      describeMcpConnectResult("codex", {
        _tag: "Success",
        value: { connected: true, error: null },
      }),
    ).toEqual({ kind: "connected", message: null });
  });

  it("carries the harness's error, and a P3 error when the command never ran", () => {
    expect(
      describeMcpConnectResult("phi", {
        _tag: "Success",
        value: { connected: false, error: "Phi MCP login did not complete." },
      }),
    ).toEqual({ kind: "error", message: "Phi MCP login did not complete." });
    expect(
      describeMcpConnectResult("codex", {
        _tag: "Success",
        value: { connected: false, error: null },
      }),
    ).toEqual({ kind: "error", message: "Codex MCP login did not complete." });
    expect(describeMcpConnectResult("codex", { _tag: "Failure" })).toEqual({
      kind: "error",
      message: "P3 could not start Codex MCP login.",
    });
  });
});
