import { describe, expect, it } from "vite-plus/test";

import {
  isRecommendedPhiVersion,
  isSupportedPhiVersion,
  MINIMUM_PHI_LIVE_MODEL_SYNC_VERSION,
  MINIMUM_PHI_VERSION,
  phiLiveModelSyncAdvisory,
  phiModelsFromRpc,
  RECOMMENDED_PHI_VERSION,
  supportsPhiLiveModelSync,
} from "./PhiProvider.ts";

describe("PhiProvider", () => {
  describe("version gate", () => {
    // The hard floor is what the RPC transport needs; every 0.83.0 Exowatt
    // build clears it. Features that arrived mid-series gate separately.
    it.each([
      ["0.82.9", false],
      ["0.83.0", true],
      ["0.83.0-exo.1", true],
      ["0.83.0-exo.34", true],
      ["0.83.0-exo.35", true],
      ["0.84.0-exo.1", true],
    ])("hard floor admits %s -> %s", (version, supported) => {
      expect(isSupportedPhiVersion(version)).toBe(supported);
    });

    it.each([
      ["0.83.0-exo.1", false],
      ["0.83.0-exo.34", false],
      ["0.83.0-exo.35", true],
      ["0.83.0-exo.36", true],
      ["0.83.0-exo.100", true],
      ["0.83.0", true],
      ["0.84.0-exo.1", true],
    ])("live model sync compares Exowatt prerelease numbers for %s", (version, supported) => {
      expect(supportsPhiLiveModelSync(version)).toBe(supported);
    });

    it("keeps the capability gate at or above the hard floor", () => {
      expect(isSupportedPhiVersion(MINIMUM_PHI_LIVE_MODEL_SYNC_VERSION)).toBe(true);
      expect(isSupportedPhiVersion(MINIMUM_PHI_VERSION)).toBe(true);
    });

    // The probe auto-updates to RECOMMENDED_PHI_VERSION, so it must be the
    // newest gate: anything P3 gates on is satisfied once the update lands.
    it("recommends the newest capability gate", () => {
      expect(RECOMMENDED_PHI_VERSION).toBe(MINIMUM_PHI_LIVE_MODEL_SYNC_VERSION);
      expect(isSupportedPhiVersion(RECOMMENDED_PHI_VERSION)).toBe(true);
      expect(supportsPhiLiveModelSync(RECOMMENDED_PHI_VERSION)).toBe(true);
      expect(isRecommendedPhiVersion("0.83.0-exo.32")).toBe(false);
      expect(isRecommendedPhiVersion("0.83.0-exo.38")).toBe(true);
    });

    it("warns, rather than fails, on a Phi that predates live model sync", () => {
      expect(phiLiveModelSyncAdvisory("0.83.0-exo.35")).toBeUndefined();
      expect(phiLiveModelSyncAdvisory("0.83.0-exo.32")).toBe(
        "Phi v0.83.0-exo.32 predates live model switching (needs v0.83.0-exo.35+); model changes apply from your next message.",
      );
    });
  });

  it("keeps native default selection and discovers provider-qualified models", () => {
    const models = phiModelsFromRpc({
      models: [
        {
          provider: "anthropic",
          id: "claude-sonnet",
          name: "Claude Sonnet",
          reasoning: true,
        },
        {
          provider: "openai",
          id: "gpt-5",
          name: "GPT-5",
          reasoning: false,
        },
      ],
    });

    expect(models.map((model) => model.slug)).toEqual([
      "default",
      "anthropic/claude-sonnet",
      "openai/gpt-5",
    ]);
    expect(models[0]?.isDefault).toBe(true);
    expect(models[1]?.capabilities?.optionDescriptors?.[0]?.id).toBe("thinkingLevel");
    expect(models[2]?.capabilities?.optionDescriptors).toEqual([]);
  });

  it("does not expose a user-selectable role option", () => {
    const models = phiModelsFromRpc({
      models: [{ provider: "openai", id: "luna", name: "Luna", reasoning: true }],
    });
    expect(models[1]?.capabilities?.optionDescriptors?.map((option) => option.id)).toEqual([
      "thinkingLevel",
    ]);
  });
  it.each(["anthropic", "openai-codex"])("offers Fast for advertised %s models", (provider) => {
    const model = phiModelsFromRpc({
      models: [{ provider, id: "supported", reasoning: true, serviceTiers: ["default", "fast"] }],
    })[1];
    expect(model?.capabilities?.optionDescriptors?.map((option) => option.id)).toEqual([
      "thinkingLevel",
      "serviceTier",
    ]);
    expect(model?.capabilities?.optionDescriptors?.[1]).toEqual({
      id: "serviceTier",
      label: "Service Tier",
      type: "select",
      currentValue: "default",
      options: [
        { id: "default", label: "Standard", isDefault: true },
        { id: "fast", label: "Fast" },
      ],
    });
  });

  it.each([undefined, ["default"], ["fast"], ["default", "priority"], "fast"])(
    "does not invent Fast support from absent or invalid tiers: %j",
    (serviceTiers) => {
      const model = phiModelsFromRpc({
        models: [{ provider: "anthropic", id: "unsupported", serviceTiers }],
      })[1];
      expect(model?.capabilities?.optionDescriptors).toEqual([]);
    },
  );

  it("offers Fast independently of reasoning support", () => {
    const model = phiModelsFromRpc({
      models: [
        {
          provider: "openai-codex",
          id: "fast-only",
          reasoning: false,
          serviceTiers: ["default", "fast"],
        },
      ],
    })[1];
    expect(model?.capabilities?.optionDescriptors?.map((option) => option.id)).toEqual([
      "serviceTier",
    ]);
  });
  describe("thinking levels", () => {
    const thinkingOptions = (model: Record<string, unknown>) => {
      const descriptor = phiModelsFromRpc({
        models: [model],
      })[1]?.capabilities?.optionDescriptors?.find((option) => option.id === "thinkingLevel");
      return descriptor?.type === "select" ? descriptor : undefined;
    };

    it("prefers the advertised thinkingLevels list", () => {
      const descriptor = thinkingOptions({
        provider: "exowatt",
        id: "terra",
        reasoning: true,
        thinkingLevels: ["off", "low", "high"],
      });
      expect(descriptor?.options.map((option) => option.id)).toEqual(["off", "low", "high"]);
      // `medium` is unsupported here, so the default must not be `medium`.
      expect(descriptor?.currentValue).toBe("high");
      expect(descriptor?.options.filter((option) => option.isDefault).map((o) => o.id)).toEqual([
        "high",
      ]);
    });

    it("derives levels from the tristate thinkingLevelMap when there is no list", () => {
      const descriptor = thinkingOptions({
        provider: "exowatt",
        id: "sol",
        reasoning: true,
        // Absent keys: standard levels stay supported, xhigh/max stay opt-in.
        thinkingLevelMap: { minimal: null, low: null, max: "max" },
      });
      expect(descriptor?.options.map((option) => option.id)).toEqual([
        "off",
        "medium",
        "high",
        "max",
      ]);
      expect(descriptor?.currentValue).toBe("medium");
    });

    it("falls back to the full set only when the model describes neither", () => {
      const descriptor = thinkingOptions({ provider: "exowatt", id: "luna", reasoning: true });
      expect(descriptor?.options.map((option) => option.id)).toEqual([
        "off",
        "minimal",
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
      ]);
      expect(descriptor?.currentValue).toBe("medium");
    });

    it("drops the thinking option when every level is unsupported", () => {
      const model = phiModelsFromRpc({
        models: [
          {
            provider: "exowatt",
            id: "mute",
            reasoning: true,
            thinkingLevels: [],
          },
        ],
      })[1];
      expect(model?.capabilities?.optionDescriptors).toEqual([]);
    });
  });

  it("deduplicates RPC models and appends custom model slugs", () => {
    const models = phiModelsFromRpc(
      {
        models: [
          { provider: "anthropic", id: "same", name: "Same" },
          { provider: "anthropic", id: "same", name: "Duplicate" },
          { provider: "", id: "invalid", name: "Invalid" },
        ],
      },
      ["openrouter/custom"],
    );

    expect(models.map((model) => model.slug)).toEqual([
      "default",
      "anthropic/same",
      "openrouter/custom",
    ]);
    expect(models[2]?.isCustom).toBe(true);
  });
});
