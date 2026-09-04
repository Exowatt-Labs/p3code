import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vitest";

import {
  AGENT_TOKEN_ORIGIN_PLACEHOLDER,
  agentMcpServerEntry,
  formatAgentTokenOutput,
} from "./agent.ts";

const expiresAt = DateTime.makeUnsafe("2026-10-04T15:00:00.000Z");

describe("t3 agent token output", () => {
  it("prints a Cursor mcp.json entry pointing at the running server's /mcp", () => {
    const output = formatAgentTokenOutput({
      sessionId: "sess_1",
      token: "tok_abc",
      label: "cursor",
      expiresAt,
      origin: "http://127.0.0.1:3773",
      client: "cursor",
    });
    expect(output).toContain('Issued agent token "cursor" (session sess_1)');
    expect(output).toContain("t3 auth session revoke sess_1");
    expect(output).toContain("Add to .cursor/mcp.json");
    expect(output).toContain('"url": "http://127.0.0.1:3773/mcp"');
    expect(output).toContain('"Authorization": "Bearer tok_abc"');
    expect(output).not.toContain('"type"');
  });

  it("spells out the http transport for Claude Code and flags a missing server", () => {
    const entry = agentMcpServerEntry({ origin: null, token: "tok", client: "claude-code" });
    expect(entry).toEqual({
      type: "http",
      url: `${AGENT_TOKEN_ORIGIN_PLACEHOLDER}/mcp`,
      headers: { Authorization: "Bearer tok" },
    });
    const output = formatAgentTokenOutput({
      sessionId: "sess_2",
      token: "tok",
      label: "claude-code",
      expiresAt,
      origin: null,
      client: "claude-code",
    });
    expect(output).toContain("Add to .mcp.json");
    expect(output).toContain("No running P3 Code server was found");
  });

  it("emits machine-readable json for scripts", () => {
    const parsed = JSON.parse(
      formatAgentTokenOutput({
        sessionId: "sess_3",
        token: "tok",
        label: "script",
        expiresAt,
        origin: "http://127.0.0.1:3773",
        client: "json",
      }),
    ) as Record<string, unknown>;
    expect(parsed).toMatchObject({
      sessionId: "sess_3",
      token: "tok",
      label: "script",
      expiresAt: "2026-10-04T15:00:00.000Z",
      origin: "http://127.0.0.1:3773",
      mcpServers: { p3: { url: "http://127.0.0.1:3773/mcp" } },
    });
  });
});
