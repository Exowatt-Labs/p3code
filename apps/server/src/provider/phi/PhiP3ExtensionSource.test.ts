import { describe, expect, it } from "vite-plus/test";

import {
  P3_PHI_THREAD_TOOL_PREFIX,
  P3_PHI_THREAD_TOOLS_ENV,
  PHI_P3_EXTENSION_SOURCE,
  PHI_P3_THREAD_TOOL_CATALOG,
} from "./PhiP3ExtensionSource.ts";

describe("PhiP3ExtensionSource thread tools", () => {
  it("bakes in the whole P3 surface an in-app session may use", () => {
    const names = PHI_P3_THREAD_TOOL_CATALOG.map((tool) => tool.name);
    for (const name of [
      "thread_list",
      "thread_create",
      "thread_forward",
      "thread_listen",
      "project_list",
      // An in-app agent may reconfigure its own environment.
      "thread_delete",
      "project_create",
      "settings_update",
      "harness_mcp_add",
      "feads_status",
      "client_settings_apply",
    ]) {
      expect(names).toContain(name);
    }
    // Browser tools go through the session-scoped preview bridge, never this catalog.
    expect(names.some((name) => name.startsWith("preview_"))).toBe(false);
    expect(new Set(names).size).toBe(names.length);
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
