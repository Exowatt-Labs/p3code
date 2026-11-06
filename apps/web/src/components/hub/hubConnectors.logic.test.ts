import type {
  ExowattConnectorCatalogEntry,
  ExowattHarnessId,
  ExowattHarnessMcpInventory,
  ExowattMcpRuntimeStatus,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildHubConnectors,
  deriveThreadMcpServers,
  hubConnectorsSummary,
  hubHarnessForDriver,
  type HubConnectorsInput,
  type McpAuthServerRow,
} from "./hubConnectors.logic";

function inventory(
  overrides: Partial<ExowattHarnessMcpInventory> & Pick<ExowattHarnessMcpInventory, "harness">,
): ExowattHarnessMcpInventory {
  return {
    label: overrides.harness === "claude" ? "Claude Code" : "Codex",
    rootPath: "/root",
    sourcePaths: ["/root/config.json"],
    supportsToggle: true,
    supportsAdd: true,
    supportsHttpHeaders: true,
    servers: [],
    warnings: [],
    ...overrides,
  } as ExowattHarnessMcpInventory;
}

function server(name: string, extra: Partial<ExowattHarnessMcpInventory["servers"][number]> = {}) {
  return {
    id: name,
    name,
    status: "enabled",
    sourcePath: "/root/config.json",
    transport: "http",
    args: [],
    envNames: [],
    ...extra,
  } as ExowattHarnessMcpInventory["servers"][number];
}

function runtime(
  name: string,
  extra: Partial<ExowattMcpRuntimeStatus> = {},
): ExowattMcpRuntimeStatus {
  return {
    name,
    transport: "http",
    enabled: true,
    authMode: "oauth",
    credential: "valid",
    needsLogin: false,
    loginInProgress: false,
    ...extra,
  } as ExowattMcpRuntimeStatus;
}

function threadRow(overrides: Partial<McpAuthServerRow> & { name: string }): McpAuthServerRow {
  return { status: "connected", detail: null, failedInThread: false, ...overrides };
}

// Sample hosted entries: the shipped catalog only knows P3 itself, so their ids are stand-ins.
const sampleId = (id: string) => id as ExowattConnectorCatalogEntry["id"];
const catalog: readonly ExowattConnectorCatalogEntry[] = [
  {
    id: sampleId("board"),
    serverName: "board",
    title: "Board",
    description: "Shared work board.",
    url: "https://board.example.com/mcp",
    auth: { kind: "user-token", fieldLabel: "token", placeholder: "tok_", help: "help" },
  },
  {
    id: sampleId("updates"),
    serverName: "updates",
    title: "Team activity",
    description: "What the team shipped.",
    url: "https://updates.example.com/mcp",
    auth: { kind: "none" },
  },
];

const base: HubConnectorsInput = {
  threadHarness: "claude",
  threadServers: [],
  inventories: [],
  runtimeStatusesByHarness: new Map(),
  runtimeSupportsEnablement: true,
  catalog,
  serverOrigin: "https://p3.local",
};

const statuses = (harness: ExowattHarnessId, rows: readonly ExowattMcpRuntimeStatus[]) =>
  new Map([[harness, new Map(rows.map((row) => [row.name, row]))]]);

describe("buildHubConnectors", () => {
  it("scopes to the thread's harness when the session has reported one", () => {
    const model = buildHubConnectors({
      ...base,
      inventories: [
        inventory({ harness: "claude", servers: [server("gmail")] }),
        inventory({ harness: "codex", servers: [server("other")] }),
      ],
    });
    expect(model.rows.filter((row) => row.status !== "not-added").map((row) => row.name)).toEqual([
      "gmail",
    ]);
  });

  it("falls back to every inventory before the thread reports", () => {
    const model = buildHubConnectors({
      ...base,
      threadHarness: null,
      inventories: [
        inventory({ harness: "claude", servers: [server("gmail")] }),
        inventory({ harness: "codex", servers: [server("other")] }),
      ],
    });
    expect(model.rows.filter((row) => row.status !== "not-added").map((row) => row.name)).toEqual([
      "gmail",
      "other",
    ]);
  });

  it("sorts rows that need attention first, in-thread failures ahead of the rest", () => {
    const model = buildHubConnectors({
      ...base,
      inventories: [
        inventory({
          harness: "claude",
          servers: [server("healthy"), server("broken"), server("stale"), server("urgent")],
        }),
      ],
      runtimeStatusesByHarness: statuses("claude", [
        runtime("healthy"),
        runtime("broken", { connectionError: "502" }),
        runtime("stale", { needsLogin: true }),
        runtime("urgent", { needsLogin: true }),
      ]),
      threadServers: [threadRow({ name: "urgent", status: "needs-auth", failedInThread: true })],
    });
    expect(model.attention.map((row) => row.name)).toEqual(["urgent", "stale", "broken"]);
    expect(model.attentionCount).toBe(3);
    expect(model.healthy.map((row) => row.name)).toEqual(["healthy"]);
  });

  it("puts a config error ahead of an unreachable server and offers Manage", () => {
    const model = buildHubConnectors({
      ...base,
      inventories: [inventory({ harness: "claude", servers: [server("a"), server("b")] })],
      runtimeStatusesByHarness: statuses("claude", [
        runtime("a", { connectionError: "502" }),
        runtime("b", { configError: "unresolved ${TOKEN}" }),
      ]),
    });
    expect(model.attention.map((row) => [row.name, row.status, row.action.kind])).toEqual([
      ["b", "config-error", "manage"],
      ["a", "failed", "reconnect"],
    ]);
  });

  it("offers a login action for a server that lost its credential", () => {
    const model = buildHubConnectors({
      ...base,
      inventories: [inventory({ harness: "claude", servers: [server("gmail")] })],
      threadServers: [threadRow({ name: "gmail", status: "needs-auth", detail: "token expired" })],
    });
    expect(model.rows[0]).toMatchObject({
      name: "gmail",
      status: "needs-auth",
      detail: "token expired",
      action: { kind: "login" },
      needsAttention: true,
    });
  });

  it("marks a disabled server without calling it a problem", () => {
    const model = buildHubConnectors({
      ...base,
      inventories: [
        inventory({ harness: "claude", servers: [server("off", { status: "disabled" })] }),
      ],
    });
    expect(model.rows[0]).toMatchObject({ status: "disabled", needsAttention: false });
    expect(model.attentionCount).toBe(0);
  });

  it("merges catalog entries that are not in the inventory and skips the ones that are", () => {
    const model = buildHubConnectors({
      ...base,
      inventories: [
        inventory({
          harness: "claude",
          servers: [server("board", { url: "https://board.example.com/mcp" })],
        }),
      ],
    });
    expect(model.rows.find((row) => row.name === "board")?.connectorId).toBe("board");
    expect(model.available.map((row) => [row.name, row.action.kind])).toEqual([["updates", "add"]]);
  });

  it("asks for a token when the catalog entry needs one", () => {
    const model = buildHubConnectors({
      ...base,
      inventories: [inventory({ harness: "claude", servers: [] })],
    });
    expect(model.available.map((row) => [row.name, row.action.kind])).toEqual([
      ["board", "add-token"],
      ["updates", "add"],
    ]);
  });

  it("offers nothing from the catalog when no harness can be written to", () => {
    const model = buildHubConnectors({
      ...base,
      inventories: [inventory({ harness: "claude", supportsAdd: false, servers: [] })],
    });
    expect(model.available).toEqual([]);
  });

  it("keeps a server the session reported that no config file owns", () => {
    const model = buildHubConnectors({
      ...base,
      inventories: [inventory({ harness: "claude", servers: [] })],
      threadServers: [threadRow({ name: "claude.ai Gmail", status: "needs-auth" })],
    });
    expect(model.attention.map((row) => row.name)).toEqual(["claude.ai Gmail"]);
    expect(model.attention[0]?.canToggle).toBe(false);
  });
});

describe("healthy vs disabled vs catalog", () => {
  it("counts one set: the header summary and the collapsed row cannot disagree", () => {
    const model = buildHubConnectors({
      ...base,
      inventories: [
        inventory({
          harness: "claude",
          servers: [
            server("a"),
            server("b"),
            server("off", { status: "disabled" }),
            server("broken"),
          ],
        }),
      ],
      runtimeStatusesByHarness: statuses("claude", [
        runtime("a"),
        runtime("b"),
        runtime("off", { enabled: false }),
        runtime("broken", { needsLogin: true }),
      ]),
    });
    expect(model.healthy.map((row) => row.name)).toEqual(["a", "b"]);
    expect(model.healthyCount).toBe(2);
    expect(model.disabled.map((row) => row.name)).toEqual(["off"]);
    expect(model.available.map((row) => row.name)).toEqual(["board", "updates"]);
    // Catalog rows are never healthy, and a disabled server is not connected.
    expect(model.healthy.some((row) => row.status === "not-added")).toBe(false);
    expect(model.healthy.some((row) => row.status === "disabled")).toBe(false);
  });

  it("does not draw or count the same server twice", () => {
    const model = buildHubConnectors({
      ...base,
      inventories: [inventory({ harness: "claude", servers: [server("Gmail"), server("gmail")] })],
    });
    expect(model.rows.filter((row) => row.status !== "not-added")).toHaveLength(1);
    expect(model.healthyCount).toBe(1);
  });
});

describe("urgent rows", () => {
  it("are only the servers whose tool failed on auth in this thread", () => {
    const model = buildHubConnectors({
      ...base,
      inventories: [
        inventory({ harness: "claude", servers: [server("gmail"), server("otter"), server("ok")] }),
      ],
      runtimeStatusesByHarness: statuses("claude", [
        runtime("gmail", { needsLogin: true }),
        runtime("otter", { needsLogin: true }),
        runtime("ok"),
      ]),
      threadServers: [threadRow({ name: "gmail", status: "needs-auth", failedInThread: true })],
    });
    expect(model.attention.map((row) => row.name)).toEqual(["gmail", "otter"]);
    expect(model.urgent.map((row) => row.name)).toEqual(["gmail"]);
  });

  it("is empty for a fresh thread that has thirty signed-out connectors", () => {
    const names = Array.from({ length: 30 }, (_, index) => `claude.ai ${index}`);
    const model = buildHubConnectors({
      ...base,
      inventories: [inventory({ harness: "claude", servers: names.map((name) => server(name)) })],
      runtimeStatusesByHarness: statuses(
        "claude",
        names.map((name) => runtime(name, { needsLogin: true })),
      ),
    });
    expect(model.attentionCount).toBe(30);
    expect(model.urgent).toEqual([]);
    expect(hubConnectorsSummary(model)).toBeNull();
  });
});

describe("hubConnectorsSummary", () => {
  it("leads with in-thread failures, otherwise counts connected and broken, never signed out", () => {
    const failedHere = buildHubConnectors({
      ...base,
      inventories: [inventory({ harness: "claude", servers: [server("a"), server("b")] })],
      runtimeStatusesByHarness: statuses("claude", [
        runtime("a", { needsLogin: true }),
        runtime("b", { needsLogin: true }),
      ]),
      threadServers: [threadRow({ name: "a", status: "needs-auth", failedInThread: true })],
    });
    expect(hubConnectorsSummary(failedHere)).toBe("1 failed in this thread");

    const signedOut = buildHubConnectors({
      ...base,
      inventories: [inventory({ harness: "claude", servers: [server("a")] })],
      runtimeStatusesByHarness: statuses("claude", [runtime("a", { needsLogin: true })]),
    });
    expect(hubConnectorsSummary(signedOut)).toBeNull();

    const mixed = buildHubConnectors({
      ...base,
      inventories: [
        inventory({ harness: "claude", servers: [server("a"), server("b"), server("c")] }),
      ],
      runtimeStatusesByHarness: statuses("claude", [
        runtime("a"),
        runtime("b", { needsLogin: true }),
        runtime("c", { connectionError: "502" }),
      ]),
    });
    expect(hubConnectorsSummary(mixed)).toBe("1 connected · 1 broken");

    const healthy = buildHubConnectors({
      ...base,
      inventories: [inventory({ harness: "claude", servers: [server("a"), server("b")] })],
    });
    expect(hubConnectorsSummary(healthy)).toBe("2 connected");
  });
});

describe("deriveThreadMcpServers", () => {
  const toolItem = (toolName: string, status: string, output: unknown = null) =>
    ({ type: "dynamic_tool", toolName, status, output }) as never;

  it("keeps each server's latest outcome and flags auth failures", () => {
    expect(
      deriveThreadMcpServers([
        toolItem("mcp__linear__get_issue", "failed", "401 Unauthorized: token expired"),
        toolItem("mcp__gmail__search", "completed"),
        toolItem("mcp__sentry__issues", "failed", "socket hang up"),
        toolItem("mcp__gmail__search", "failed", { error: "Please sign in again" }),
      ]),
    ).toEqual([
      expect.objectContaining({ name: "linear", status: "needs-auth", failedInThread: true }),
      expect.objectContaining({ name: "gmail", status: "needs-auth", failedInThread: true }),
      expect.objectContaining({ name: "sentry", status: "failed", failedInThread: false }),
    ]);
  });

  it("recovers a server whose later call succeeded and skips P3's own server and running calls", () => {
    expect(
      deriveThreadMcpServers([
        toolItem("mcp__linear__get_issue", "failed", "401"),
        toolItem("mcp__linear__get_issue", "completed"),
        toolItem("mcp__t3-code__delegate_task", "completed"),
        toolItem("mcp__figma__get", "running"),
      ]),
    ).toEqual([expect.objectContaining({ name: "linear", status: "connected" })]);
  });
});

describe("hubHarnessForDriver", () => {
  it("maps the drivers P3 manages MCP for", () => {
    expect(hubHarnessForDriver("claudeAgent")).toBe("claude");
    expect(hubHarnessForDriver("codex")).toBe("codex");
    expect(hubHarnessForDriver("phi")).toBe("phi");
    expect(hubHarnessForDriver("cursor")).toBeNull();
  });
});
