import * as Context from "effect/Context";
import * as Option from "effect/Option";
import { Tool } from "effect/unstable/ai";
import { EXOWATT_THREAD_TOOL_DESCRIPTION_VARIANTS } from "@t3tools/contracts";

import { ClientSettingsToolkit } from "../../mcp/toolkits/clientSettings/tools.ts";
import { CommandCenterToolkit } from "../../mcp/toolkits/commandCenter/tools.ts";
import { HarnessToolkit } from "../../mcp/toolkits/harness/tools.ts";
import { SettingsToolkit } from "../../mcp/toolkits/settings/tools.ts";
import {
  P3_PHI_AGENT_PROFILE_ENV,
  PHI_RELAY_ACTIVE_MCP_TOOL_NAMES,
  PHI_RELAY_ALLOWED_TOOLS,
  PHI_RELAY_SYSTEM_PROMPT,
} from "./PhiRelayProfile.ts";

/** Env var the adapter sets to "1" when the session's credential carries the thread toolkit. */
export const P3_PHI_THREAD_TOOLS_ENV = "P3_PHI_THREAD_TOOLS";
/** Phi tool name prefix for the bridged P3 thread tools (`p3_thread_list`, …). */
export const P3_PHI_THREAD_TOOL_PREFIX = "p3_";

export interface PhiP3ThreadToolDefinition {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: unknown;
}

/**
 * Exowatt: the P3 tools a regular (non-relay) Phi session gets, bridged by
 * the extension over plain HTTP to P3's `/mcp`: threads and projects,
 * settings, harness configuration and client-settings push -- the same surface
 * an outside agent token gets. Baked in at materialization time from the same
 * `Tool` definitions the MCP server registers, so names and schemas cannot
 * drift. Relay sessions use Phi's native MCP client instead (see
 * PhiRelayProfile), so they are not double-registered.
 */
const coordinatorInputSchema = (inputSchema: unknown, textDescription: string): unknown => {
  if (typeof inputSchema !== "object" || inputSchema === null || Array.isArray(inputSchema)) {
    return inputSchema;
  }
  const schema = inputSchema as Record<string, unknown>;
  const properties =
    typeof schema.properties === "object" &&
    schema.properties !== null &&
    !Array.isArray(schema.properties)
      ? (schema.properties as Record<string, unknown>)
      : {};
  const text =
    typeof properties.text === "object" &&
    properties.text !== null &&
    !Array.isArray(properties.text)
      ? (properties.text as Record<string, unknown>)
      : {};
  return {
    ...schema,
    properties: {
      ...properties,
      text: { ...text, description: textDescription },
    },
  };
};

export const PHI_P3_THREAD_TOOL_CATALOG: ReadonlyArray<PhiP3ThreadToolDefinition> = [
  ...Object.values(CommandCenterToolkit.tools),
  ...Object.values(SettingsToolkit.tools),
  ...Object.values(HarnessToolkit.tools),
  ...Object.values(ClientSettingsToolkit.tools),
].map((tool) => {
  const inputSchema = Tool.getJsonSchema(tool);
  const variant =
    tool.name === "thread_forward"
      ? {
          description: EXOWATT_THREAD_TOOL_DESCRIPTION_VARIANTS.coordinator.threadForward,
          textDescription: EXOWATT_THREAD_TOOL_DESCRIPTION_VARIANTS.coordinator.threadForwardText,
        }
      : tool.name === "thread_create"
        ? {
            description: EXOWATT_THREAD_TOOL_DESCRIPTION_VARIANTS.coordinator.threadCreate,
            textDescription: EXOWATT_THREAD_TOOL_DESCRIPTION_VARIANTS.coordinator.threadCreateText,
          }
        : undefined;
  return {
    name: tool.name,
    title: Context.getOption(tool.annotations, Tool.Title).pipe(Option.getOrElse(() => tool.name)),
    description: variant?.description ?? Tool.getDescription(tool) ?? "",
    inputSchema: variant
      ? coordinatorInputSchema(inputSchema, variant.textDescription)
      : inputSchema,
  };
});

/**
 * Source materialized beside P3's runtime data and loaded explicitly by Phi.
 *
 * It keeps Phi's own ~/.pi/agent discovery enabled while adding two P3-owned
 * boundaries: runtime-mode approval enforcement and scoped P3 browser tools.
 *
 * Exowatt: when the session is a Command Center relay (P3_PHI_AGENT_PROFILE
 * is "relay") it also installs the relay system prompt and narrows the active
 * tools to the relay's own P3 MCP thread tools plus subagents. The relay values are baked
 * in at materialization time so the extension needs nothing at runtime beyond
 * the env the adapter already sets.
 */
export const PHI_P3_EXTENSION_SOURCE = String.raw`
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const runtimeMode = process.env.P3_PHI_RUNTIME_MODE ?? "approval-required";
const agentProfile = process.env[${JSON.stringify(P3_PHI_AGENT_PROFILE_ENV)}];
const RELAY_SYSTEM_PROMPT = ${JSON.stringify(PHI_RELAY_SYSTEM_PROMPT)};
const RELAY_ALLOWED_TOOLS = new Set([
  ...${JSON.stringify(PHI_RELAY_ALLOWED_TOOLS)},
  ...${JSON.stringify(PHI_RELAY_ACTIVE_MCP_TOOL_NAMES)},
]);
const endpoint = process.env.P3_PHI_MCP_ENDPOINT;
const authorization = process.env.P3_PHI_MCP_AUTHORIZATION;
const threadToolsEnabled = process.env[${JSON.stringify(P3_PHI_THREAD_TOOLS_ENV)}] === "1";
const THREAD_TOOL_PREFIX = ${JSON.stringify(P3_PHI_THREAD_TOOL_PREFIX)};
const THREAD_TOOLS: ReadonlyArray<{
  name: string;
  title: string;
  description: string;
  inputSchema: unknown;
}> = ${JSON.stringify(PHI_P3_THREAD_TOOL_CATALOG)};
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

const MCP_PROTOCOL_VERSION = "2025-06-18";
let mcpSessionId: string | null = null;
let mcpInitialized: Promise<void> | null = null;

function parseMcpBody(text: string): any {
  // Streamable HTTP answers a POST as JSON or as an SSE stream; take the last data frame.
  if (text.startsWith("event:") || text.startsWith("data:")) {
    let last: string | null = null;
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith("data:")) last = line.slice(5).trim();
    }
    return last ? JSON.parse(last) : null;
  }
  return text.trim() ? JSON.parse(text) : null;
}

async function postMcp(body: unknown): Promise<any> {
  if (!endpoint || !authorization) {
    throw new Error("P3 MCP integration is unavailable for this session.");
  }
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization,
      "mcp-protocol-version": MCP_PROTOCOL_VERSION,
      ...(mcpSessionId ? { "mcp-session-id": mcpSessionId } : {}),
    },
    body: JSON.stringify(body),
  });
  const sessionId = response.headers.get("mcp-session-id");
  if (sessionId) mcpSessionId = sessionId;
  if (!response.ok) {
    throw new Error("P3 MCP request failed with HTTP " + response.status + ".");
  }
  return parseMcpBody(await response.text());
}

async function ensureMcpSession(): Promise<void> {
  if (mcpSessionId) return;
  if (!mcpInitialized) {
    mcpInitialized = (async () => {
      const init = await postMcp({
        jsonrpc: "2.0",
        id: crypto.randomUUID(),
        method: "initialize",
        params: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "p3-phi-extension", version: "1" },
        },
      });
      if (init?.error) throw new Error(init.error.message ?? "P3 MCP initialize failed.");
      await postMcp({ jsonrpc: "2.0", method: "notifications/initialized" });
    })().catch((error) => {
      mcpInitialized = null;
      throw error;
    });
  }
  await mcpInitialized;
}

async function callP3Tool(name: string, args: unknown): Promise<unknown> {
  await ensureMcpSession();
  const payload = await postMcp({
    jsonrpc: "2.0",
    id: crypto.randomUUID(),
    method: "tools/call",
    params: { name, arguments: args ?? {} },
  });
  if (payload?.error) {
    // A dead session id gets one fresh handshake before giving up.
    if (payload.error.code === -32600 && mcpSessionId) {
      mcpSessionId = null;
      mcpInitialized = null;
      return callP3Tool(name, args);
    }
    throw new Error(payload.error.message ?? "P3 tool call failed.");
  }
  const result = payload?.result;
  if (result?.isError) {
    const text = Array.isArray(result.content)
      ? result.content.map((part: any) => part?.text ?? "").join("\n")
      : "";
    throw new Error(text || "P3 tool call failed.");
  }
  if (result?.structuredContent !== undefined) return result.structuredContent;
  if (Array.isArray(result?.content)) {
    return result.content.map((part: any) => part?.text ?? "").join("\n");
  }
  return result;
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
    .filter((name) => RELAY_ALLOWED_TOOLS.has(name));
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

function installThreadTools(phi: ExtensionAPI) {
  for (const tool of THREAD_TOOLS) {
    phi.registerTool({
      name: THREAD_TOOL_PREFIX + tool.name,
      label: tool.title,
      description: tool.description,
      parameters: Type.Unsafe(tool.inputSchema as any),
      async execute(_id, params) {
        return toolResult(await callP3Tool(tool.name, params));
      },
    });
  }
}

export default function (phi: ExtensionAPI) {
  if (agentProfile === "relay") installRelayProfile(phi);
  // Exowatt: regular sessions get the P3 thread tools bridged here; the relay
  // already has them through Phi's native MCP client as mcp_p3_*.
  if (agentProfile !== "relay" && threadToolsEnabled && endpoint && authorization) {
    installThreadTools(phi);
  }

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
