import {
  P3_PHI_AGENT_PROFILE_ENV,
  PHI_RELAY_ALLOWED_TOOLS,
  PHI_RELAY_SYSTEM_PROMPT,
  PHI_RELAY_TOOL_PREFIX,
} from "./PhiRelayProfile.ts";

/**
 * Source materialized beside P3's runtime data and loaded explicitly by Phi.
 *
 * It keeps Phi's own ~/.pi/agent discovery enabled while adding two P3-owned
 * boundaries: runtime-mode approval enforcement and scoped P3 browser tools.
 *
 * Exowatt: when the session is a Command Center relay (P3_PHI_AGENT_PROFILE
 * is "relay") it also installs the relay system prompt and narrows the active
 * tools to the P3 MCP thread tools plus subagents. The relay values are baked
 * in at materialization time so the extension needs nothing at runtime beyond
 * the env the adapter already sets.
 */
export const PHI_P3_EXTENSION_SOURCE = String.raw`
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const runtimeMode = process.env.P3_PHI_RUNTIME_MODE ?? "approval-required";
const agentProfile = process.env[${JSON.stringify(P3_PHI_AGENT_PROFILE_ENV)}];
const RELAY_SYSTEM_PROMPT = ${JSON.stringify(PHI_RELAY_SYSTEM_PROMPT)};
const RELAY_TOOL_PREFIX = ${JSON.stringify(PHI_RELAY_TOOL_PREFIX)};
const RELAY_ALLOWED_TOOLS = new Set(${JSON.stringify(PHI_RELAY_ALLOWED_TOOLS)});
const endpoint = process.env.P3_PHI_MCP_ENDPOINT;
const authorization = process.env.P3_PHI_MCP_AUTHORIZATION;
const autoApprovedTools = new Set(
  runtimeMode === "full-access"
    ? ["*"]
    : runtimeMode === "auto-accept-edits"
      ? ["read", "grep", "find", "ls", "edit", "write"]
      : ["read", "grep", "find", "ls"],
);

function summarizeInput(input: unknown): string {
  try {
    const json = JSON.stringify(input);
    return json.length > 600 ? json.slice(0, 600) + "…" : json;
  } catch {
    return "[unserializable input]";
  }
}

async function callP3Tool(name: string, args: unknown): Promise<unknown> {
  if (!endpoint || !authorization) {
    throw new Error("P3 browser integration is unavailable for this session.");
  }
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  if (!response.ok) {
    throw new Error("P3 browser tool failed with HTTP " + response.status + ".");
  }
  const payload = await response.json();
  if (payload?.error) {
    throw new Error(payload.error.message ?? "P3 browser tool failed.");
  }
  return payload?.result;
}

function toolResult(value: unknown) {
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
    details: {},
  };
}

function relayToolNames(phi: ExtensionAPI): string[] {
  return phi
    .getAllTools()
    .map((tool) => tool.name)
    .filter((name) => name.startsWith(RELAY_TOOL_PREFIX) || RELAY_ALLOWED_TOOLS.has(name));
}

function installRelayProfile(phi: ExtensionAPI) {
  // Re-apply on every turn: bridged MCP tools register after session start,
  // and nothing else may widen the relay's tool list.
  const restrict = () => {
    phi.setActiveTools(relayToolNames(phi));
  };
  phi.on("session_start", restrict);
  phi.on("before_agent_start", async () => {
    restrict();
    return { systemPrompt: RELAY_SYSTEM_PROMPT };
  });
}

export default function (phi: ExtensionAPI) {
  if (agentProfile === "relay") installRelayProfile(phi);

  phi.on("tool_call", async (event, ctx) => {
    if (autoApprovedTools.has("*") || autoApprovedTools.has(event.toolName)) {
      return undefined;
    }
    if (!ctx.hasUI) {
      return { block: true, reason: "P3 approval UI is unavailable." };
    }
    const allowed = await ctx.ui.confirm(
      "Allow Phi tool: " + event.toolName,
      summarizeInput(event.input),
    );
    return allowed ? undefined : { block: true, reason: "Declined in P3 Code." };
  });

  if (!endpoint || !authorization) return;

  phi.registerTool({
    name: "preview_inspect",
    label: "Inspect preview",
    description: "Inspect the active P3 browser preview's semantic structure.",
    parameters: Type.Object({
      maxDepth: Type.Optional(Type.Number()),
      maxNodes: Type.Optional(Type.Number()),
    }),
    async execute(_id, params) {
      return toolResult(await callP3Tool("preview_inspect", params));
    },
  });
  phi.registerTool({
    name: "browser_open_path",
    label: "Open preview path",
    description: "Open a path in the active P3 browser preview.",
    parameters: Type.Object({ path: Type.String() }),
    async execute(_id, params) {
      return toolResult(await callP3Tool("browser_open_path", params));
    },
  });
  phi.registerTool({
    name: "browser_logs",
    label: "Read browser logs",
    description: "Read recent console logs from the active P3 browser preview.",
    parameters: Type.Object({}),
    async execute(_id, params) {
      return toolResult(await callP3Tool("browser_logs", params));
    },
  });
  phi.registerTool({
    name: "browser_network_requests",
    label: "Read browser network",
    description: "Read recent network requests from the active P3 browser preview.",
    parameters: Type.Object({}),
    async execute(_id, params) {
      return toolResult(await callP3Tool("browser_network_requests", params));
    },
  });
  phi.registerTool({
    name: "browser_screenshot",
    label: "Capture preview",
    description: "Capture a screenshot of the active P3 browser preview.",
    parameters: Type.Object({ fullPage: Type.Optional(Type.Boolean()) }),
    async execute(_id, params) {
      return toolResult(await callP3Tool("browser_screenshot", params));
    },
  });
}
`.trimStart();
