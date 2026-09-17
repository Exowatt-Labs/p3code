// Exowatt: which MCP tools each kind of principal may see in `tools/list`.
import type * as McpInvocationContext from "./McpInvocationContext.ts";

/**
 * The preview toolkit needs a provider session bound to a browser tab, so a
 * coding agent holding a `t3 agent token` credential only ever gets a refusal
 * from it and is not shown it. Everything else -- threads, projects, settings,
 * harness configuration, feads, client settings -- is available to both
 * principals: an agent running inside P3 may reconfigure the environment it
 * runs on, the same as an outside agent the user connected. Destructive tools
 * still take `confirm: true`, and every handler re-checks the "command-center"
 * capability on call, so this is presentation, not the security boundary.
 *
 * The Effect McpServer answers `tools/list` for every client from one shared
 * registry (its `EnabledWhen` annotation sees the client's initialize payload,
 * not our credential), so the filtering happens on the response.
 */
const PROVIDER_ONLY_TOOL_PREFIXES: ReadonlyArray<string> = ["preview_"];

export const isMcpToolVisibleToScope = (
  scope: McpInvocationContext.McpInvocationScope,
  toolName: string,
): boolean =>
  scope.principal !== "environment-session" ||
  !PROVIDER_ONLY_TOOL_PREFIXES.some((prefix) => toolName.startsWith(prefix));
