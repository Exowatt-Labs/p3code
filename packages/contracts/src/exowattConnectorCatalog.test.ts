import * as Schema from "effect/Schema";
import { assert, describe, it } from "@effect/vitest";

import { EXOWATT_CONNECTOR_CATALOG, ExowattConnectorId } from "./exowattConnectorCatalog.ts";
import { EXOWATT_FLUXBOTS_DEFAULT_BASE_URL } from "./exowattFluxbots.ts";

const isConnectorId = Schema.is(ExowattConnectorId);

describe("EXOWATT_CONNECTOR_CATALOG", () => {
  it("describes the FluxBots hosted connector", () => {
    const fluxbots = EXOWATT_CONNECTOR_CATALOG.find((entry) => entry.id === "fluxbots");

    assert.deepStrictEqual(fluxbots, {
      id: "fluxbots",
      serverName: "fluxbots",
      title: "FluxBots",
      description:
        "Talk to your FluxBots, read their threads, and create tickets and routines from a coding session.",
      url: "https://fluxbots.apps.exowatt.com/mcp",
      auth: {
        kind: "user-token",
        fieldLabel: "FluxBots personal token",
        placeholder: "fxb_…",
        help: "Mint it in Lightspeed → Agents → Connect; P3 writes it into the selected harness's MCP config as an Authorization header and keeps no copy; revoke it in Lightspeed.",
      },
    });
  });

  it("keeps every catalog id within the connector id schema", () => {
    for (const entry of EXOWATT_CONNECTOR_CATALOG) {
      assert.isTrue(isConnectorId(entry.id));
    }
  });
});

describe("FluxBots host", () => {
  it("defaults to the platform edge, never the office-shadowed AWS dev host", () => {
    // fluxbots.dev.exowatt.com resolves to a self-signed proxy on the office network and VPN.
    assert.strictEqual(EXOWATT_FLUXBOTS_DEFAULT_BASE_URL, "https://fluxbots.apps.exowatt.com");
    const fluxbots = EXOWATT_CONNECTOR_CATALOG.find((entry) => entry.id === "fluxbots");
    assert.strictEqual(fluxbots?.url, `${EXOWATT_FLUXBOTS_DEFAULT_BASE_URL}/mcp`);
  });
});
