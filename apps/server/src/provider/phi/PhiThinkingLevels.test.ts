import * as NodeAssert from "node:assert/strict";
import { describe, it } from "vite-plus/test";

import { phiDefaultThinkingLevel, phiSupportedThinkingLevels } from "./PhiThinkingLevels.ts";

describe("phiSupportedThinkingLevels", () => {
  it("prefers the advertised array over the tristate map", () => {
    NodeAssert.deepStrictEqual(
      phiSupportedThinkingLevels({
        thinkingLevels: ["off", "high", "nonsense"],
        thinkingLevelMap: { high: null },
      }),
      ["off", "high"],
    );
  });

  it("reads the tristate map: null is unsupported, xhigh/max are opt-in", () => {
    NodeAssert.deepStrictEqual(
      phiSupportedThinkingLevels({ thinkingLevelMap: { minimal: null, high: "high", max: "max" } }),
      ["off", "low", "medium", "high", "max"],
    );
  });

  it("falls back to the full set when the model describes neither", () => {
    NodeAssert.deepStrictEqual(phiSupportedThinkingLevels({ id: "terra" }), [
      "off",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
  });
});

describe("phiDefaultThinkingLevel", () => {
  it("picks medium when the model has it", () => {
    NodeAssert.equal(phiDefaultThinkingLevel(["off", "low", "medium", "high"]), "medium");
  });

  it("steps up before down when medium is unsupported", () => {
    NodeAssert.equal(phiDefaultThinkingLevel(["off", "low", "high"]), "high");
  });

  it("returns the only level a thinking-less model offers", () => {
    // phi #44 reports `["off"]` for a non-reasoning model: sending anything
    // else is what the gateway answers with `Invalid effort level`.
    NodeAssert.equal(phiDefaultThinkingLevel(["off"]), "off");
  });

  it("has nothing to send when the model advertises no levels", () => {
    NodeAssert.equal(phiDefaultThinkingLevel([]), undefined);
  });
});
