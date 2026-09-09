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
    expect(models[2]?.capabilities?.optionDescriptors?.map((option) => option.id)).toEqual([
      "agentProfile",
    ]);
  });

  it("offers the Command Center relay role on every model (Exowatt)", () => {
    const models = phiModelsFromRpc(
      { models: [{ provider: "openai", id: "luna", name: "Luna", reasoning: true }] },
      ["openrouter/custom"],
    );
    for (const model of models) {
      const role = model.capabilities?.optionDescriptors?.find(
        (option) => option.id === "agentProfile",
      );
      expect(role?.type).toBe("select");
      expect(role?.type === "select" ? role.options.map((choice) => choice.id) : []).toEqual([
        "standard",
        "relay",
      ]);
    }
    // Thinking stays first so the picker order is unchanged for reasoning models.
    expect(models[1]?.capabilities?.optionDescriptors?.map((option) => option.id)).toEqual([
      "thinkingLevel",
      "agentProfile",
    ]);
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
