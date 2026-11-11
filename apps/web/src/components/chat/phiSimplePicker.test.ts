import { describe, expect, it } from "vite-plus/test";

import { phiSimpleTriggerLabel } from "./phiSimplePicker";

const picker = {
  efforts: ["low", "medium", "high", "max"],
  models: [
    { slug: "exowatt/opus", label: "Opus", vendor: "anthropic", efforts: { high: "high" } },
    { slug: "exowatt/kimi", label: "Kimi", vendor: null, efforts: null },
  ],
};

describe("simple Phi picker", () => {
  it("names the trigger by label and tier, and by label alone off the tiers", () => {
    const label = (model: string, level: string | null) =>
      phiSimpleTriggerLabel(picker, model, level)?.label ?? null;
    expect(label("exowatt/opus", "high")).toBe("Opus · High");
    expect(label("exowatt/opus", "xhigh")).toBe("Opus");
    expect(label("exowatt/opus", null)).toBe("Opus");
    // Opus takes no effort under Low here, and Kimi none at all.
    expect(label("exowatt/opus", "low")).toBe("Opus");
    expect(label("exowatt/kimi", "high")).toBe("Kimi");
    expect(label("exowatt/sonnet", "high")).toBeNull();
  });
});
