// Exowatt distro: one shape for "which MCP servers does this session have, and
// which of them need a login", whatever the harness.
//
// Claude Code says it in the SDK's `init` message (`mcp_servers: [{name,
// status}]`) and, when a credential dies mid-session, in a tool result that
// reads "needs you to sign in again". Codex answers `mcpServerStatus/list`
// with an `authStatus` per server and streams `mcpServer/statusUpdated`. Phi
// has `phi mcp status --json`, which `exowattHarnessConfig.ts` already parses
// into `ExowattMcpRuntimeStatus` rows. The helpers here translate each of
// those into `ExowattMcpServerStatusEntry` rows for the
// `exowatt.mcp-servers.updated` runtime event; the composer turns
// `needs-auth` rows into a Connect button.
import type {
  ExowattHarnessMcpStatusResult,
  ExowattMcpServerAuthStatus,
  ExowattMcpServerStatusEntry,
  ExowattMcpServersUpdatedPayload,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

/** A tool result's auth complaint is kept to one line for the row. */
const DETAIL_MAX_LENGTH = 200;

function trimDetail(text: string | undefined): string | undefined {
  const line = text?.replace(/\s+/gu, " ").trim();
  if (!line) return undefined;
  return line.length > DETAIL_MAX_LENGTH ? `${line.slice(0, DETAIL_MAX_LENGTH - 1)}…` : line;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

// ---------------------------------------------------------------------------
// Claude Code
// ---------------------------------------------------------------------------

const CLAUDE_STATUS: Record<string, ExowattMcpServerAuthStatus> = {
  connected: "connected",
  "needs-auth": "needs-auth",
  needs_auth: "needs-auth",
  failed: "failed",
  pending: "pending",
  disabled: "disabled",
};

/**
 * The `mcp_servers` rows of the SDK `init` message. Claude Code reports every
 * server it tried to connect for this session — the claude.ai connectors
 * included — with `connected | failed | needs-auth | pending | disabled`.
 * Rows without a name are dropped; an unknown status is kept as `pending`
 * rather than pretending it is connected.
 */
export function claudeInitMcpServers(message: unknown): ReadonlyArray<ExowattMcpServerStatusEntry> {
  const servers = asRecord(message)?.mcp_servers;
  if (!Array.isArray(servers)) return [];
  const rows: Array<ExowattMcpServerStatusEntry> = [];
  for (const entry of servers) {
    const record = asRecord(entry);
    const name = typeof record?.name === "string" ? record.name.trim() : "";
    if (!name) continue;
    const rawStatus = typeof record?.status === "string" ? record.status.trim().toLowerCase() : "";
    rows.push({ name, status: CLAUDE_STATUS[rawStatus] ?? "pending" });
  }
  return rows;
}

/**
 * Claude Code names an MCP tool `mcp__<server>__<tool>`, with every character
 * of the server name that is not a letter, digit, `_` or `-` replaced by `_`
 * (`claude.ai Gmail` → `claude_ai_Gmail`). Both sides are folded the same way
 * so a tool name can be matched back to the server the `init` message named.
 */
export function mcpServerSlug(name: string): string {
  return name
    .trim()
    .replace(/[^A-Za-z0-9_-]/gu, "_")
    .toLowerCase();
}

/** The server slug of a Claude Code MCP tool name, or nothing for any other tool. */
export function claudeMcpToolServerSlug(toolName: string): string | undefined {
  const match = /^mcp__(.+?)__[^_].*$/u.exec(toolName.trim());
  const slug = match?.[1];
  return slug ? slug.toLowerCase() : undefined;
}

/**
 * The phrases Claude Code puts in a failed MCP tool result when the server's
 * credential is gone: the claude.ai connector wording ("needs you to sign in
 * again (run /mcp to re-authenticate)"), the generic OAuth wording, and the
 * bare HTTP status a strict server returns.
 */
const AUTH_FAILURE = new RegExp(
  [
    "needs you to sign in",
    "sign in again",
    "re-?authenticate",
    "needs authentication",
    "authentication (?:is )?required",
    "not authenticated",
    "unauthenticated",
    "invalid[_ ]token",
    "token (?:has )?expired",
    "expired token",
    "\\b401\\b",
    "unauthorized",
  ].join("|"),
  "iu",
);

/** True when a failed tool result reads like a lost credential rather than a bad call. */
export function isMcpAuthFailureText(text: string | undefined): boolean {
  return text !== undefined && AUTH_FAILURE.test(text);
}

/**
 * The `tool-result` row for a Claude Code MCP tool that failed on
 * authentication: the server's real name when the `init` inventory knew the
 * slug, else the slug itself so the row still points somewhere.
 */
export function claudeToolAuthFailure(input: {
  readonly toolName: string;
  readonly isError: boolean;
  readonly text: string | undefined;
  readonly serverNamesBySlug: ReadonlyMap<string, string>;
}): ExowattMcpServerStatusEntry | undefined {
  if (!input.isError) return undefined;
  const slug = claudeMcpToolServerSlug(input.toolName);
  if (!slug || !isMcpAuthFailureText(input.text)) return undefined;
  const detail = trimDetail(input.text);
  return {
    name: input.serverNamesBySlug.get(slug) ?? slug,
    status: "needs-auth",
    ...(detail ? { detail } : {}),
  };
}

/** Slug → name for every server the `init` message named, for `claudeToolAuthFailure`. */
export function mcpServerNamesBySlug(
  servers: ReadonlyArray<Pick<ExowattMcpServerStatusEntry, "name">>,
): Map<string, string> {
  const result = new Map<string, string>();
  for (const server of servers) result.set(mcpServerSlug(server.name), server.name);
  return result;
}

// ---------------------------------------------------------------------------
// Codex
// ---------------------------------------------------------------------------

/**
 * One row of `mcpServerStatus/list` (`authStatus`: `unsupported` — no auth,
 * `bearerToken` — a static header, `oAuth` — a live OAuth credential,
 * `notLoggedIn` — OAuth configured and no credential). Only the last one is a
 * login the person can run.
 */
export function codexServerStatusEntry(input: {
  readonly name: string;
  readonly authStatus: string;
}): ExowattMcpServerStatusEntry {
  return {
    name: input.name,
    status: input.authStatus === "notLoggedIn" ? "needs-auth" : "connected",
  };
}

/**
 * A `mcpServer/statusUpdated` notification: Codex starting, finishing or
 * failing to start one server. `failed` with `reauthenticationRequired` is the
 * login case; any other failure is unreachable, not unauthenticated.
 */
export function codexStatusUpdatedEntry(input: {
  readonly name: string;
  readonly status: string;
  readonly failureReason?: string | null | undefined;
  readonly error?: string | null | undefined;
}): ExowattMcpServerStatusEntry {
  const detail = trimDetail(input.error ?? undefined);
  const withDetail = (status: ExowattMcpServerAuthStatus): ExowattMcpServerStatusEntry => ({
    name: input.name,
    status,
    ...(detail ? { detail } : {}),
  });
  switch (input.status) {
    case "ready":
      return withDetail("connected");
    case "starting":
      return withDetail("pending");
    case "cancelled":
      return withDetail("disabled");
    case "failed":
      return withDetail(
        input.failureReason === "reauthenticationRequired" ? "needs-auth" : "failed",
      );
    default:
      return withDetail("pending");
  }
}

// ---------------------------------------------------------------------------
// Phi (and any harness `exowattHarnessConfig.ts` can ask over its CLI)
// ---------------------------------------------------------------------------

/**
 * `ExowattMcpRuntimeStatus` rows (Phi's `phi mcp status --json`, Claude Code's
 * `claude mcp list`, Codex's `codex mcp list --json`) as session rows. A
 * config error means the harness dropped the server before it could connect.
 */
export function runtimeStatusEntries(
  result: ExowattHarnessMcpStatusResult,
): ReadonlyArray<ExowattMcpServerStatusEntry> {
  if (!result.available) return [];
  return result.servers.map((server) => {
    const detail = trimDetail(server.configError ?? server.connectionError ?? undefined);
    const status: ExowattMcpServerAuthStatus = !server.enabled
      ? "disabled"
      : server.configError
        ? "failed"
        : server.connectionError
          ? "failed"
          : server.needsLogin || server.credential === "expired"
            ? "needs-auth"
            : "connected";
    return { name: server.name, status, ...(detail ? { detail } : {}) };
  });
}

// ---------------------------------------------------------------------------
// Activity row
// ---------------------------------------------------------------------------

/** "2 MCP servers need sign-in", "MCP server Gmail needs sign-in", or "MCP servers updated". */
export function summarizeMcpServersUpdate(payload: ExowattMcpServersUpdatedPayload): string {
  const needing = payload.servers.filter((server) => server.status === "needs-auth");
  if (needing.length === 1) return `MCP server ${needing[0]!.name} needs sign-in`;
  if (needing.length > 1) return `${needing.length} MCP servers need sign-in`;
  return payload.partial ? "MCP server status updated" : "MCP servers updated";
}

// ---------------------------------------------------------------------------
// Codex session runtime → adapter hand-off
// ---------------------------------------------------------------------------

/**
 * The synthetic notification `CodexSessionRuntime` emits after `thread/start`
 * with the `mcpServerStatus/list` answer, for `CodexAdapter` to map. Named
 * under `exowatt/` so it can never collide with an app-server method.
 */
export const EXOWATT_CODEX_MCP_INVENTORY_METHOD = "exowatt/mcpServers/inventory";

export const CodexMcpInventoryNotification = Schema.Struct({
  servers: Schema.Array(Schema.Struct({ name: Schema.String, authStatus: Schema.String })),
});
export type CodexMcpInventoryNotification = typeof CodexMcpInventoryNotification.Type;
