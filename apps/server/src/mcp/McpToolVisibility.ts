// Exowatt: which MCP tools each kind of principal may see and call.
import type * as McpInvocationContext from "./McpInvocationContext.ts";

/**
 * Exowatt: which tools each kind of MCP principal may see in `tools/list`.
 *
 * The preview toolkit needs a provider session bound to a browser tab, so a
 * coding agent holding a `t3 agent token` credential only ever gets a refusal
 * from it. Conversely the settings, harness, feads, provider, theme and
 * client-settings tools (and the destructive project/thread tools) reconfigure
 * the environment itself, so an in-app agent session -- which runs inside the
 * environment it would be changing -- never sees them; only a human-minted
 * environment session does. Every handler re-checks its principal on call,
 * so this is presentation, not the security boundary.
 *
 * The Effect McpServer answers `tools/list` for every client from one shared
 * registry (its `EnabledWhen` annotation sees the client's initialize payload,
 * not our credential), so the filtering happens here, on the response.
 */
const PROVIDER_ONLY_TOOL_PREFIXES: ReadonlyArray<string> = ["preview_"];
export const ENVIRONMENT_ONLY_TOOL_PREFIXES: ReadonlyArray<string> = [
  "client_settings_",
  "settings_",
  "server_config_",
  "keybinding_",
  "provider_",
  "theme_",
  "harness_",
  "connector_",
  "feads_",
  "project_create",
  "project_update",
  "project_delete",
  "thread_delete",
  "thread_revert",
];

export const isMcpToolVisibleToScope = (
  scope: McpInvocationContext.McpInvocationScope,
  toolName: string,
): boolean =>
  scope.principal === "provider-session"
    ? !ENVIRONMENT_ONLY_TOOL_PREFIXES.some((prefix) => toolName.startsWith(prefix))
    : !PROVIDER_ONLY_TOOL_PREFIXES.some((prefix) => toolName.startsWith(prefix));

/** Tool names an in-app provider session may see; used to bridge them into harnesses that need a static list. */
export const isMcpToolVisibleToProviderSession = (toolName: string): boolean =>
  !ENVIRONMENT_ONLY_TOOL_PREFIXES.some((prefix) => toolName.startsWith(prefix));
