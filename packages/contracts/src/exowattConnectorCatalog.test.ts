import * as Schema from "effect/Schema";
import { assert, describe, it } from "@effect/vitest";

import { EXOWATT_CONNECTOR_CATALOG, ExowattConnectorId } from "./exowattConnectorCatalog.ts";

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
      url: "https://fluxbots.dev.exowatt.com/mcp",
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
