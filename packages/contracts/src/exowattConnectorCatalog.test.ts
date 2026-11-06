import * as Schema from "effect/Schema";
import { assert, describe, it } from "@effect/vitest";

import { EXOWATT_CONNECTOR_CATALOG, ExowattConnectorId } from "./exowattConnectorCatalog.ts";

const isConnectorId = Schema.is(ExowattConnectorId);

describe("EXOWATT_CONNECTOR_CATALOG", () => {
  it("describes P3's own connector", () => {
    const p3 = EXOWATT_CONNECTOR_CATALOG.find((entry) => entry.id === "p3");

    assert.deepStrictEqual(p3, {
      id: "p3",
      serverName: "p3",
      title: "P3 Code",
      description: "Let a coding agent drive P3: threads, transcripts, summaries.",
      url: null,
      auth: { kind: "p3-agent-token", tokenLabel: "coding-agent" },
    });
  });

  it("keeps every catalog id within the connector id schema", () => {
    for (const entry of EXOWATT_CONNECTOR_CATALOG) {
      assert.isTrue(isConnectorId(entry.id));
    }
  });
});
