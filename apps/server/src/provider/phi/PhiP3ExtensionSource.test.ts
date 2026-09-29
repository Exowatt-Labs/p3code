import { describe, expect, it } from "vite-plus/test";
import { EXOWATT_THREAD_TOOL_DESCRIPTION_VARIANTS } from "@t3tools/contracts";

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

  it("uses the coordinator contract for the baked thread tools", () => {
    const forward = PHI_P3_THREAD_TOOL_CATALOG.find((tool) => tool.name === "thread_forward");
    const create = PHI_P3_THREAD_TOOL_CATALOG.find((tool) => tool.name === "thread_create");
    expect(forward?.description).toBe(EXOWATT_THREAD_TOOL_DESCRIPTION_VARIANTS.threadForward);
    expect(create?.description).toBe(EXOWATT_THREAD_TOOL_DESCRIPTION_VARIANTS.threadCreate);
    expect(
      (forward?.inputSchema as { properties: { text: { description: string } } }).properties.text
        .description,
    ).toBe(EXOWATT_THREAD_TOOL_DESCRIPTION_VARIANTS.threadForwardText);
    expect(
      (create?.inputSchema as { properties: { text: { description: string } } }).properties.text
        .description,
    ).toBe(EXOWATT_THREAD_TOOL_DESCRIPTION_VARIANTS.threadCreateText);
  });

  it("registers the bridged tools under the p3_ prefix only when the adapter says so", () => {
    expect(PHI_P3_EXTENSION_SOURCE).toContain(`process.env["${P3_PHI_THREAD_TOOLS_ENV}"] === "1"`);
    expect(PHI_P3_EXTENSION_SOURCE).toContain(`"${P3_PHI_THREAD_TOOL_PREFIX}"`);
    expect(PHI_P3_EXTENSION_SOURCE).toContain("threadToolsEnabled && endpoint && authorization");
    // The catalog rides along as data, so the extension needs no runtime fetch.
    expect(PHI_P3_EXTENSION_SOURCE).toContain('"name":"thread_list"');
    // Tool calls go through a real MCP handshake, not bare tools/call posts.
    expect(PHI_P3_EXTENSION_SOURCE).toContain('method: "initialize"');
    expect(PHI_P3_EXTENSION_SOURCE).toContain("mcp-session-id");
    expect(PHI_P3_EXTENSION_SOURCE).toContain("P3 toolkit credential rejected (HTTP 401)");
  });
});
