import { describe, expect, it } from "vite-plus/test";

import {
  P3_PHI_THREAD_TOOL_PREFIX,
  P3_PHI_THREAD_TOOLS_ENV,
  PHI_P3_EXTENSION_SOURCE,
  PHI_P3_THREAD_TOOL_CATALOG,
} from "./PhiP3ExtensionSource.ts";

describe("PhiP3ExtensionSource thread tools", () => {
  it("bakes in the provider-session view of the thread toolkit", () => {
    const names = PHI_P3_THREAD_TOOL_CATALOG.map((tool) => tool.name);
    expect(names).toContain("thread_list");
    expect(names).toContain("thread_create");
    expect(names).toContain("thread_forward");
    expect(names).toContain("thread_listen");
    expect(names).toContain("project_list");
    // Destructive and environment-only tools never reach an in-app session.
    expect(names).not.toContain("thread_delete");
    expect(names).not.toContain("thread_revert");
    expect(names).not.toContain("project_create");
    expect(names).not.toContain("project_delete");
    for (const tool of PHI_P3_THREAD_TOOL_CATALOG) {
      expect(tool.description.length).toBeGreaterThan(0);
      expect((tool.inputSchema as { type?: string }).type).toBe("object");
    }
  });

  it("registers the bridged tools under the p3_ prefix only when the adapter says so", () => {
    expect(PHI_P3_EXTENSION_SOURCE).toContain(`process.env["${P3_PHI_THREAD_TOOLS_ENV}"] === "1"`);
    expect(PHI_P3_EXTENSION_SOURCE).toContain(`"${P3_PHI_THREAD_TOOL_PREFIX}"`);
    expect(PHI_P3_EXTENSION_SOURCE).toContain('agentProfile !== "relay" && threadToolsEnabled');
    // The catalog rides along as data, so the extension needs no runtime fetch.
    expect(PHI_P3_EXTENSION_SOURCE).toContain('"name":"thread_list"');
    // Tool calls go through a real MCP handshake, not bare tools/call posts.
    expect(PHI_P3_EXTENSION_SOURCE).toContain('method: "initialize"');
    expect(PHI_P3_EXTENSION_SOURCE).toContain("mcp-session-id");
  });
});
