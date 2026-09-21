import type { ExowattHarnessMcpStatusResult } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import {
  claudeInitMcpServers,
  claudeMcpToolServerSlug,
  claudeToolAuthFailure,
  codexServerStatusEntry,
  codexStatusUpdatedEntry,
  isMcpAuthFailureText,
  mcpServerNamesBySlug,
  mcpServerSlug,
  runtimeStatusEntries,
  summarizeMcpServersUpdate,
} from "./exowattMcpServerStatus.ts";

describe("Exowatt MCP server status rows", () => {
  it("reads the Claude Code init inventory and keeps unknown statuses pending", () => {
    const rows = claudeInitMcpServers({
      type: "system",
      subtype: "init",
      mcp_servers: [
        { name: "claude.ai Gmail", status: "needs-auth" },
        { name: "p3", status: "connected" },
        { name: "claude.ai Super Charles", status: "failed" },
        { name: "later", status: "pending" },
        { name: "off", status: "disabled" },
        { name: "odd", status: "something-new" },
        { status: "connected" },
      ],
    });
    expect(rows).toEqual([
      { name: "claude.ai Gmail", status: "needs-auth" },
      { name: "p3", status: "connected" },
      { name: "claude.ai Super Charles", status: "failed" },
      { name: "later", status: "pending" },
      { name: "off", status: "disabled" },
      { name: "odd", status: "pending" },
    ]);
    expect(claudeInitMcpServers({ subtype: "init" })).toEqual([]);
    expect(claudeInitMcpServers(null)).toEqual([]);
  });

  it("folds server names the way Claude Code names MCP tools", () => {
    expect(mcpServerSlug("claude.ai Gmail")).toBe("claude_ai_gmail");
    expect(mcpServerSlug("slack-mcp")).toBe("slack-mcp");
    expect(claudeMcpToolServerSlug("mcp__claude_ai_Gmail__search_threads")).toBe("claude_ai_gmail");
    expect(claudeMcpToolServerSlug("mcp__slack-mcp__send")).toBe("slack-mcp");
    expect(claudeMcpToolServerSlug("Bash")).toBeUndefined();
    expect(claudeMcpToolServerSlug("mcp__")).toBeUndefined();
  });

  it("recognises the auth wording of a failed tool result and nothing else", () => {
    expect(
      isMcpAuthFailureText(
        'MCP server "claude.ai Gmail" needs you to sign in again (run /mcp to re-authenticate)',
      ),
    ).toBe(true);
    expect(isMcpAuthFailureText("HTTP 401 Unauthorized")).toBe(true);
    expect(isMcpAuthFailureText("Authentication required: token expired")).toBe(true);
    expect(isMcpAuthFailureText("Thread not found: 12345")).toBe(false);
    expect(isMcpAuthFailureText("Error POSTing to endpoint: HTTP 502 Bad gateway")).toBe(false);
    expect(isMcpAuthFailureText(undefined)).toBe(false);
  });

  it("names the server of a failed MCP tool from the init inventory, else by slug", () => {
    const names = mcpServerNamesBySlug([{ name: "claude.ai Gmail" }, { name: "monday" }]);
    expect(
      claudeToolAuthFailure({
        toolName: "mcp__claude_ai_Gmail__search_threads",
        isError: true,
        text: 'MCP server "claude.ai Gmail" needs you to sign in again (run /mcp to re-authenticate)',
        serverNamesBySlug: names,
      }),
    ).toEqual({
      name: "claude.ai Gmail",
      status: "needs-auth",
      detail:
        'MCP server "claude.ai Gmail" needs you to sign in again (run /mcp to re-authenticate)',
    });
    expect(
      claudeToolAuthFailure({
        toolName: "mcp__linear__list_issues",
        isError: true,
        text: "401 Unauthorized",
        serverNamesBySlug: names,
      }),
    ).toEqual({ name: "linear", status: "needs-auth", detail: "401 Unauthorized" });
    expect(
      claudeToolAuthFailure({
        toolName: "mcp__monday__boards",
        isError: false,
        text: "needs you to sign in",
        serverNamesBySlug: names,
      }),
    ).toBeUndefined();
    expect(
      claudeToolAuthFailure({
        toolName: "mcp__monday__boards",
        isError: true,
        text: "Board 7 does not exist",
        serverNamesBySlug: names,
      }),
    ).toBeUndefined();
    expect(
      claudeToolAuthFailure({
        toolName: "Bash",
        isError: true,
        text: "401 Unauthorized",
        serverNamesBySlug: names,
      }),
    ).toBeUndefined();
  });

  it("maps Codex auth statuses and startup updates", () => {
    expect(codexServerStatusEntry({ name: "linear", authStatus: "notLoggedIn" })).toEqual({
      name: "linear",
      status: "needs-auth",
    });
    expect(codexServerStatusEntry({ name: "p3", authStatus: "bearerToken" })).toEqual({
      name: "p3",
      status: "connected",
    });
    expect(codexServerStatusEntry({ name: "cua", authStatus: "unsupported" }).status).toBe(
      "connected",
    );
    expect(
      codexStatusUpdatedEntry({
        name: "linear",
        status: "failed",
        failureReason: "reauthenticationRequired",
        error: "token revoked",
      }),
    ).toEqual({ name: "linear", status: "needs-auth", detail: "token revoked" });
    expect(codexStatusUpdatedEntry({ name: "x", status: "failed", error: "ECONNREFUSED" })).toEqual(
      { name: "x", status: "failed", detail: "ECONNREFUSED" },
    );
    expect(codexStatusUpdatedEntry({ name: "x", status: "ready" })).toEqual({
      name: "x",
      status: "connected",
    });
    expect(codexStatusUpdatedEntry({ name: "x", status: "starting" }).status).toBe("pending");
    expect(codexStatusUpdatedEntry({ name: "x", status: "cancelled" }).status).toBe("disabled");
  });

  it("maps Phi runtime rows: config errors and unreachable servers fail, logins are needs-auth", () => {
    const status: ExowattHarnessMcpStatusResult = {
      available: true,
      supportsEnablement: true,
      servers: [
        {
          name: "feads",
          transport: "http",
          enabled: true,
          authMode: "static",
          credential: "n/a",
          needsLogin: false,
          loginInProgress: false,
          configError:
            "feads.headers.Authorization references $FEADS_AGENT_TOKEN, which is not set.",
        },
        {
          name: "slack",
          transport: "http",
          enabled: true,
          authMode: "oauth",
          credential: "absent",
          needsLogin: true,
          loginInProgress: false,
          configError: null,
        },
        {
          name: "monday",
          transport: "http",
          enabled: true,
          authMode: "oauth",
          credential: "expired",
          needsLogin: false,
          loginInProgress: false,
          configError: null,
        },
        {
          name: "p3",
          transport: "http",
          enabled: true,
          authMode: "static",
          credential: "n/a",
          needsLogin: false,
          loginInProgress: false,
          configError: null,
        },
        {
          name: "old",
          transport: "stdio",
          enabled: false,
          authMode: "none",
          credential: "n/a",
          needsLogin: false,
          loginInProgress: false,
          configError: null,
        },
        {
          name: "dead",
          transport: "http",
          enabled: true,
          authMode: "oauth",
          credential: "n/a",
          needsLogin: false,
          loginInProgress: false,
          configError: null,
          connectionError: "HTTP 502",
        },
      ],
    };
    expect(runtimeStatusEntries(status)).toEqual([
      {
        name: "feads",
        status: "failed",
        detail: "feads.headers.Authorization references $FEADS_AGENT_TOKEN, which is not set.",
      },
      { name: "slack", status: "needs-auth" },
      { name: "monday", status: "needs-auth" },
      { name: "p3", status: "connected" },
      { name: "old", status: "disabled" },
      { name: "dead", status: "failed", detail: "HTTP 502" },
    ]);
    expect(runtimeStatusEntries({ available: false, servers: [] })).toEqual([]);
  });

  it("summarises the row for the work log", () => {
    expect(
      summarizeMcpServersUpdate({
        harness: "claude",
        source: "session-init",
        partial: false,
        servers: [
          { name: "claude.ai Gmail", status: "needs-auth" },
          { name: "p3", status: "connected" },
        ],
      }),
    ).toBe("MCP server claude.ai Gmail needs sign-in");
    expect(
      summarizeMcpServersUpdate({
        harness: "phi",
        source: "status-probe",
        partial: false,
        servers: [
          { name: "slack", status: "needs-auth" },
          { name: "monday", status: "needs-auth" },
        ],
      }),
    ).toBe("2 MCP servers need sign-in");
    expect(
      summarizeMcpServersUpdate({
        harness: "codex",
        source: "status-update",
        partial: true,
        servers: [{ name: "linear", status: "connected" }],
      }),
    ).toBe("MCP server status updated");
    expect(
      summarizeMcpServersUpdate({
        harness: "codex",
        source: "session-init",
        partial: false,
        servers: [],
      }),
    ).toBe("MCP servers updated");
  });
});
