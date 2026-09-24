// Exowatt distro: what the composer knows about the MCP servers of the active
// thread's harness session, folded from `exowatt.mcp-servers.updated`
// activities (see the server's `exowattMcpServerStatus.ts`).
//
// A whole inventory (`partial: false`) replaces everything known so far; a
// partial update (a Codex `mcpServer/statusUpdated`, a Claude Code tool that
// answered "needs you to sign in again") changes only the servers it names.
// The rows that need a login become the Connect banner.
import type {
  ExowattMcpServerAuthStatus,
  ExowattMcpServersHarness,
  ExowattMcpServersUpdatedPayload,
  OrchestrationThreadActivity,
} from "@t3tools/contracts";

export const EXOWATT_MCP_SERVERS_ACTIVITY_KIND = "exowatt.mcp-servers.updated";

export interface McpAuthServerRow {
  readonly name: string;
  readonly status: ExowattMcpServerAuthStatus;
  readonly detail: string | null;
  /** True when a tool of this server failed on auth mid-thread: the urgent case. */
  readonly failedInThread: boolean;
}

export interface McpAuthSnapshot {
  readonly harness: ExowattMcpServersHarness;
  /** Every server the session reported, needs-auth first, in-thread failures before the rest. */
  readonly servers: ReadonlyArray<McpAuthServerRow>;
  readonly needsAuth: ReadonlyArray<McpAuthServerRow>;
  /**
   * Changes whenever the set of servers needing a login grows or a tool fails
   * on auth, and not otherwise, so a dismissed banner stays dismissed until
   * there is something new to say.
   */
  readonly revision: string;
  readonly updatedAt: string;
}

const HARNESSES: ReadonlySet<string> = new Set(["phi", "codex", "claude"]);
const STATUSES: ReadonlySet<string> = new Set([
  "connected",
  "needs-auth",
  "failed",
  "pending",
  "disabled",
]);

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readPayload(
  activity: OrchestrationThreadActivity,
): ExowattMcpServersUpdatedPayload | null {
  const payload = asRecord(activity.payload);
  if (!payload) return null;
  const harness = payload.harness;
  const source = payload.source;
  if (typeof harness !== "string" || !HARNESSES.has(harness)) return null;
  if (typeof source !== "string") return null;
  if (!Array.isArray(payload.servers)) return null;
  const servers: Array<ExowattMcpServersUpdatedPayload["servers"][number]> = [];
  for (const entry of payload.servers) {
    const record = asRecord(entry);
    const name = typeof record?.name === "string" ? record.name.trim() : "";
    const status = record?.status;
    if (!name || typeof status !== "string" || !STATUSES.has(status)) continue;
    const detail = typeof record?.detail === "string" ? record.detail.trim() : "";
    servers.push({
      name,
      status: status as ExowattMcpServerAuthStatus,
      ...(detail ? { detail } : {}),
    });
  }
  return {
    harness: harness as ExowattMcpServersHarness,
    source: source as ExowattMcpServersUpdatedPayload["source"],
    partial: payload.partial === true,
    servers,
  };
}

/** Names compared the way Claude Code folds them into tool names, so `claude.ai Gmail` and `claude_ai_gmail` are one row. */
function rowKey(name: string): string {
  return name.replace(/[^A-Za-z0-9_-]/gu, "_").toLowerCase();
}

function compareActivities(
  left: OrchestrationThreadActivity,
  right: OrchestrationThreadActivity,
): number {
  if (left.sequence !== undefined && right.sequence !== undefined) {
    return left.sequence - right.sequence;
  }
  return left.createdAt.localeCompare(right.createdAt);
}

function rank(row: McpAuthServerRow): number {
  if (row.status === "needs-auth") return row.failedInThread ? 0 : 1;
  if (row.status === "failed") return 2;
  if (row.status === "pending") return 3;
  if (row.status === "connected") return 4;
  return 5;
}

/**
 * The latest MCP inventory of the thread's session. `null` until a session
 * has reported one. Rows are keyed by folded name; a partial update for a
 * server the inventory never named still adds a row, since the person can
 * connect it either way.
 */
export function deriveMcpAuthSnapshot(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
): McpAuthSnapshot | null {
  const relevant = activities
    .filter((activity) => activity.kind === EXOWATT_MCP_SERVERS_ACTIVITY_KIND)
    .toSorted(compareActivities);
  if (relevant.length === 0) return null;

  let harness: ExowattMcpServersHarness | null = null;
  let rows = new Map<string, McpAuthServerRow>();
  let revision = "";
  let updatedAt = "";

  for (const activity of relevant) {
    const payload = readPayload(activity);
    if (!payload) continue;
    if (harness !== payload.harness || !payload.partial) {
      // A new inventory (or a new harness on the thread) replaces what was known.
      harness = payload.harness;
      rows = new Map();
    }
    const before = new Set(
      [...rows.values()]
        .filter((row) => row.status === "needs-auth")
        .map((row) => rowKey(row.name)),
    );
    let newlyNeedsAuth = false;
    for (const server of payload.servers) {
      const key = rowKey(server.name);
      const failedInThread = payload.source === "tool-result" && server.status === "needs-auth";
      rows.set(key, {
        name: server.name,
        status: server.status,
        detail: server.detail ?? null,
        failedInThread:
          failedInThread ||
          (server.status === "needs-auth" && rows.get(key)?.failedInThread === true),
      });
      if (server.status === "needs-auth" && (failedInThread || !before.has(key))) {
        newlyNeedsAuth = true;
      }
    }
    if (newlyNeedsAuth || revision === "") revision = activity.id;
    updatedAt = activity.createdAt;
  }

  if (harness === null) return null;
  const servers = [...rows.values()].toSorted(
    (left, right) =>
      rank(left) - rank(right) ||
      left.name.localeCompare(right.name, undefined, { sensitivity: "base" }),
  );
  return {
    harness,
    servers,
    needsAuth: servers.filter((row) => row.status === "needs-auth"),
    revision,
    updatedAt,
  };
}

/**
 * The composer's view of a snapshot: only the servers whose tool failed on
 * auth during this thread, i.e. the ones the agent actually ran into. A
 * session that merely started without a credential for thirty claude.ai
 * connectors is a settings fact, not a prompt, so the banner stays away until
 * the harness reports a failure. Null when nothing failed.
 */
export function promptedMcpAuthSnapshot(snapshot: McpAuthSnapshot | null): McpAuthSnapshot | null {
  if (!snapshot) return null;
  const prompted = snapshot.needsAuth.filter((row) => row.failedInThread);
  if (prompted.length === 0) return null;
  return { ...snapshot, needsAuth: prompted };
}

/**
 * What a dismissal of the banner covers: the harness and the servers that need
 * a login, with in-thread failures marked, in a stable order. Thread-agnostic,
 * so one dismissal hides the same notice in every thread.
 */
export function mcpAuthDismissKey(snapshot: McpAuthSnapshot): string {
  const rows = snapshot.needsAuth
    .map((row) => `${rowKey(row.name)}${row.failedInThread ? "!" : ""}`)
    .toSorted();
  return `${snapshot.harness}:${rows.join(",")}`;
}

/** "Claude Code", "Codex", "Phi" for the banner copy. */
export function mcpHarnessLabel(harness: ExowattMcpServersHarness): string {
  switch (harness) {
    case "claude":
      return "Claude Code";
    case "codex":
      return "Codex";
    case "phi":
      return "Phi";
  }
}

/** The CLI the Connect button runs, for the banner's one line of explanation. */
export function mcpLoginCommand(harness: ExowattMcpServersHarness, name: string): string {
  const quoted = /\s/u.test(name) ? `"${name}"` : name;
  return `${harness} mcp login ${quoted}`;
}
