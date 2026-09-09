import { describe, expect, it } from "vite-plus/test";
import { ProviderInstanceId, type ModelSelection } from "@t3tools/contracts";

import {
  isExowattRelayModelSelection,
  PHI_RELAY_ACTIVE_MCP_TOOL_NAMES,
  PHI_RELAY_ALLOWED_TOOLS,
  PHI_RELAY_MCP_CONFIG,
  PHI_RELAY_SYSTEM_PROMPT,
  phiRelayToolName,
  relayProfileChanged,
} from "./PhiRelayProfile.ts";

const base: ModelSelection = { instanceId: ProviderInstanceId.make("phi"), model: "openai/luna" };
const relay: ModelSelection = { ...base, options: [{ id: "agentProfile", value: "relay" }] };
const standard: ModelSelection = { ...base, options: [{ id: "agentProfile", value: "standard" }] };

describe("PhiRelayProfile", () => {
  it("recognises the relay profile only when the option says so", () => {
    expect(isExowattRelayModelSelection(relay)).toBe(true);
    expect(isExowattRelayModelSelection(standard)).toBe(false);
    expect(isExowattRelayModelSelection(base)).toBe(false);
    expect(isExowattRelayModelSelection(null)).toBe(false);
    expect(isExowattRelayModelSelection(undefined)).toBe(false);
  });

  it("flags a profile change only when relay-ness flips", () => {
    expect(relayProfileChanged(base, relay)).toBe(true);
    expect(relayProfileChanged(relay, standard)).toBe(true);
    expect(relayProfileChanged(undefined, relay)).toBe(true);
    expect(relayProfileChanged(relay, { ...relay, model: "anthropic/other" })).toBe(false);
    expect(relayProfileChanged(base, standard)).toBe(false);
    expect(relayProfileChanged(null, undefined)).toBe(false);
  });

  it("ships an MCP config that holds no secret and resolves from the adapter env", () => {
    const config = JSON.parse(PHI_RELAY_MCP_CONFIG) as {
      mcpServers: Record<string, { type: string; url: string; headers: Record<string, string> }>;
      toolMode: string;
    };
    expect(config.toolMode).toBe("eager");
    const p3 = config.mcpServers.p3;
    expect(p3?.type).toBe("http");
    expect(p3?.url).toBe("${P3_PHI_MCP_ENDPOINT}");
    expect(p3?.headers.Authorization).toBe("${P3_PHI_MCP_AUTHORIZATION}");
    expect(PHI_RELAY_MCP_CONFIG).not.toMatch(/Bearer /);
  });

  it("names tools the way Phi bridges them and keeps only the subagent tool native", () => {
    expect(phiRelayToolName("thread_forward")).toBe("mcp_p3_thread_forward");
    for (const tool of [
      "thread_forward",
      "thread_create",
      "thread_respond",
      "thread_listen",
      "thread_supervise",
      "thread_release",
      "thread_unsupervise",
    ]) {
      expect(PHI_RELAY_SYSTEM_PROMPT).toContain(phiRelayToolName(tool));
    }
    expect(PHI_RELAY_ALLOWED_TOOLS).toEqual(["subagent"]);
    // The relay is pinned to its thread tools even though the server offers more.
    expect(PHI_RELAY_ACTIVE_MCP_TOOL_NAMES).toContain("mcp_p3_thread_forward");
    expect(PHI_RELAY_ACTIVE_MCP_TOOL_NAMES).not.toContain("mcp_p3_thread_delete");
    expect(PHI_RELAY_ACTIVE_MCP_TOOL_NAMES).not.toContain("mcp_p3_settings_update");
    // Relay, not planner.
    expect(PHI_RELAY_SYSTEM_PROMPT).toMatch(/do not plan, think, summarize, or decide/i);
    expect(PHI_RELAY_SYSTEM_PROMPT).toMatch(/verbatim/);
    // The composer's Route-to choice rides on the message as a <route_to> block.
    expect(PHI_RELAY_SYSTEM_PROMPT).toContain("<route_to>");
    expect(PHI_RELAY_SYSTEM_PROMPT).toMatch(/never include the block itself/i);
  });
});
