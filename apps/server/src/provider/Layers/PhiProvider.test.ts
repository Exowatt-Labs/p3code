import { describe, expect, it } from "vite-plus/test";

import { isSupportedPhiVersion, phiModelsFromRpc } from "./PhiProvider.ts";

describe("PhiProvider", () => {
  describe("version gate", () => {
    it.each([
      ["0.83.0-exo.1", false],
      ["0.83.0-exo.34", false],
      ["0.83.0-exo.35", true],
      ["0.83.0-exo.36", true],
      ["0.83.0-exo.100", true],
    ])("compares Exowatt prerelease numbers for %s", (version, supported) => {
      expect(isSupportedPhiVersion(version)).toBe(supported);
    });

    it.each([
      ["0.82.9", false],
      ["0.83.0", true],
      ["0.84.0-exo.1", true],
    ])("keeps normal semver ordering for %s", (version, supported) => {
      expect(isSupportedPhiVersion(version)).toBe(supported);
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
