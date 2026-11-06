import {
  EXOWATT_CONNECTOR_CATALOG,
  type ExowattConnectorCatalogEntry,
  type ExowattHarnessId,
  type ExowattHarnessMcpInventory,
  type ExowattMcpServer,
} from "@t3tools/contracts";
import { assert, describe, it } from "vite-plus/test";

import {
  buildConnectorAddInput,
  connectorHarnessActions,
  connectorUnavailableSummary,
  isConnectorInInventory,
  normalizeMcpUrl,
  preferredServerOrigin,
  resolveConnectorUrl,
  summarizeAutoConnectReport,
} from "./exowattConnectors.logic";

function entry(id: ExowattConnectorCatalogEntry["id"]): ExowattConnectorCatalogEntry {
  const found = EXOWATT_CONNECTOR_CATALOG.find((candidate) => candidate.id === id);
  assert.ok(found, `catalog is missing ${id}`);
  return found;
}

/** Sample hosted entries; the shipped catalog only has P3 itself. */
const tokenEntry: ExowattConnectorCatalogEntry = {
  ...entry("p3"),
  serverName: "board",
  title: "Board",
  url: "https://board.example.com/mcp",
  auth: {
    kind: "user-token",
    fieldLabel: "board token",
    placeholder: "tok_…",
    help: "From the board's settings.",
  },
};
const openEntry: ExowattConnectorCatalogEntry = {
  ...entry("p3"),
  serverName: "activity",
  title: "Activity",
  url: "https://activity.example.com/mcp",
  auth: { kind: "none" },
};

function server(url: string): ExowattMcpServer {
  return {
    id: `phi:${url}`,
    name: "existing",
    status: "enabled",
    sourcePath: "/tmp/mcp.json",
    transport: "http",
    url,
    args: [],
    envNames: [],
  };
}

function inventory(
  harness: ExowattHarnessId,
  overrides: Partial<ExowattHarnessMcpInventory> = {},
): ExowattHarnessMcpInventory {
  return {
    harness,
    label: harness === "codex" ? "Codex" : "Phi",
    rootPath: `/tmp/${harness}`,
    sourcePaths: [`/tmp/${harness}/mcp.json`],
    supportsToggle: false,
    supportsAdd: true,
    supportsHttpHeaders: true,
    servers: [],
    warnings: [],
    ...overrides,
  };
}

describe("normalizeMcpUrl", () => {
  it("ignores case and a trailing slash", () => {
    assert.equal(
      normalizeMcpUrl("HTTPS://Board.Example.com/mcp/"),
      normalizeMcpUrl("https://board.example.com/mcp"),
    );
  });

  it("keeps different paths and ports apart", () => {
    assert.notEqual(
      normalizeMcpUrl("http://127.0.0.1:3773/mcp"),
      normalizeMcpUrl("http://127.0.0.1:3774/mcp"),
    );
    assert.notEqual(
      normalizeMcpUrl("https://example.test/mcp"),
      normalizeMcpUrl("https://example.test/other"),
    );
  });

  it("returns null for nothing and falls back for unparseable values", () => {
    assert.equal(normalizeMcpUrl(undefined), null);
    assert.equal(normalizeMcpUrl("  "), null);
    assert.equal(normalizeMcpUrl("not a url/"), "not a url");
  });
});

describe("resolveConnectorUrl", () => {
  it("uses the catalog URL when the connector is remote", () => {
    assert.equal(resolveConnectorUrl(tokenEntry, null), "https://board.example.com/mcp");
  });

  it("builds p3's URL from the server origin", () => {
    assert.equal(
      resolveConnectorUrl(entry("p3"), "http://127.0.0.1:3773/"),
      "http://127.0.0.1:3773/mcp",
    );
  });

  it("has no URL for p3 until an origin is known", () => {
    assert.equal(resolveConnectorUrl(entry("p3"), null), null);
  });
});

describe("isConnectorInInventory", () => {
  it("matches an entry already written by hand", () => {
    assert.equal(
      isConnectorInInventory(
        inventory("phi", { servers: [server("https://board.example.com/mcp/")] }),
        "https://board.example.com/mcp",
      ),
      true,
    );
  });

  it("does not match a different server", () => {
    assert.equal(
      isConnectorInInventory(
        inventory("phi", { servers: [server("https://mcp.monday.com/mcp")] }),
        "https://board.example.com/mcp",
      ),
      false,
    );
  });
});

describe("connectorHarnessActions", () => {
  it("offers a button per harness that can be written to", () => {
    const actions = connectorHarnessActions({
      entry: openEntry,
      url: "https://activity.example.com/mcp",
      inventories: [inventory("phi"), inventory("cursor")],
    });

    assert.deepEqual(
      actions.map((action) => action.state.kind),
      ["add", "add"],
    );
  });

  it("skips harnesses that cannot be added to", () => {
    const actions = connectorHarnessActions({
      entry: openEntry,
      url: "https://activity.example.com/mcp",
      inventories: [inventory("phi", { supportsAdd: false }), inventory("cursor")],
    });

    assert.deepEqual(
      actions.map((action) => action.harness),
      ["cursor"],
    );
  });

  it("reports a connector that is already there", () => {
    const actions = connectorHarnessActions({
      entry: tokenEntry,
      url: "https://board.example.com/mcp",
      inventories: [inventory("phi", { servers: [server("https://board.example.com/mcp")] })],
    });

    assert.equal(actions[0]?.state.kind, "added");
  });

  it("refuses a token-bearing connector on a harness with nowhere to keep the token", () => {
    const actions = connectorHarnessActions({
      entry: tokenEntry,
      url: "https://board.example.com/mcp",
      inventories: [inventory("codex", { supportsHttpHeaders: false })],
    });

    const state = actions[0]?.state;
    assert.equal(state?.kind, "unavailable");
    assert.match(state?.kind === "unavailable" ? state.reason : "", /by hand/);
  });

  it("names every blocked harness in one sentence", () => {
    const actions = connectorHarnessActions({
      entry: tokenEntry,
      url: "https://board.example.com/mcp",
      inventories: [
        inventory("codex", { label: "Codex", supportsHttpHeaders: false }),
        inventory("grok", { label: "Grok", supportsHttpHeaders: false }),
        inventory("phi"),
      ],
    });

    const summary = connectorUnavailableSummary(actions);
    assert.equal(
      summary,
      "Codex, Grok: nowhere to keep the token for an HTTP server, so add it there by hand.",
    );
  });

  it("has no summary when every harness can take the connector", () => {
    assert.equal(
      connectorUnavailableSummary(
        connectorHarnessActions({
          entry: openEntry,
          url: "https://activity.example.com/mcp",
          inventories: [inventory("phi")],
        }),
      ),
      null,
    );
  });

  it("still offers a tokenless connector on a harness without headers", () => {
    const actions = connectorHarnessActions({
      entry: openEntry,
      url: "https://activity.example.com/mcp",
      inventories: [inventory("codex", { supportsHttpHeaders: false })],
    });

    assert.equal(actions[0]?.state.kind, "add");
  });

  it("says so when p3's own address is unknown", () => {
    const actions = connectorHarnessActions({
      entry: entry("p3"),
      url: null,
      inventories: [inventory("phi")],
    });

    assert.equal(actions[0]?.state.kind, "unavailable");
  });
});

describe("buildConnectorAddInput", () => {
  it("writes a user token as an Authorization header", () => {
    const input = buildConnectorAddInput({
      entry: tokenEntry,
      harness: "phi",
      url: "https://board.example.com/mcp",
      token: "  tok_secret  ",
    });

    assert.deepEqual(input, {
      harness: "phi",
      name: "board",
      transport: "http",
      url: "https://board.example.com/mcp",
      args: [],
      env: [],
      headers: [{ name: "Authorization", value: "Bearer tok_secret" }],
    });
  });

  it("omits headers entirely when there is no token", () => {
    const input = buildConnectorAddInput({
      entry: openEntry,
      harness: "cursor",
      url: "https://activity.example.com/mcp",
    });

    assert.equal("headers" in input, false);
  });
});

describe("preferredServerOrigin", () => {
  it("prefers the origin the server recorded", () => {
    assert.equal(
      preferredServerOrigin({
        issuedOrigin: "http://127.0.0.1:3773",
        clientOrigin: "https://relay.example",
      }),
      "http://127.0.0.1:3773",
    );
  });

  it("falls back to the client origin", () => {
    assert.equal(
      preferredServerOrigin({ issuedOrigin: null, clientOrigin: "https://relay.example" }),
      "https://relay.example",
    );
    assert.equal(preferredServerOrigin({ issuedOrigin: null, clientOrigin: null }), null);
  });
});

describe("summarizeAutoConnectReport", () => {
  const inventories = [inventory("phi"), inventory("codex")];

  it("names what happened to each harness", () => {
    assert.equal(
      summarizeAutoConnectReport({
        report: {
          enabled: true,
          origin: "http://127.0.0.1:3773",
          harnesses: [
            { harness: "phi", action: "added", detail: "" },
            { harness: "codex", action: "rotated", detail: "" },
          ],
        },
        inventories,
      }),
      "Connected: Phi. Reconnected: Codex.",
    );
  });

  it("gives the one reason when nothing was touched", () => {
    assert.equal(
      summarizeAutoConnectReport({
        report: {
          enabled: false,
          origin: null,
          harnesses: [
            { harness: "phi", action: "skipped", detail: "Auto-connect is switched off." },
            { harness: "codex", action: "skipped", detail: "Auto-connect is switched off." },
          ],
        },
        inventories,
      }),
      "Auto-connect is switched off.",
    );
  });

  it("keeps a harness P3 could not write out of the good news", () => {
    assert.equal(
      summarizeAutoConnectReport({
        report: {
          enabled: true,
          origin: "http://127.0.0.1:3773",
          harnesses: [
            { harness: "phi", action: "unchanged", detail: "" },
            { harness: "codex", action: "failed", detail: "" },
            { harness: "cursor", action: "skipped", detail: "not installed" },
          ],
        },
        inventories,
      }),
      "Already connected: Phi. Could not write: Codex.",
    );
  });
});
