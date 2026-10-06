import { describe, expect, it } from "vite-plus/test";

import { phiModelsFromRpc, phiSlashCommandsFromRpc } from "./PhiProvider.ts";

describe("PhiProvider", () => {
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
    expect(models[2]?.capabilities?.optionDescriptors ?? []).toEqual([]);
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

  it("exposes skills and prompt templates from get_commands as slash commands", () => {
    const commands = phiSlashCommandsFromRpc({
      commands: [
        { name: "skill:report-tldr", description: "Emoji TL;DR", source: "skill" },
        { name: "fix-tests", description: "  ", source: "prompt" },
        { name: "ponytail", description: "Set mode", source: "extension" },
        { name: "skill:report-tldr", source: "skill" },
        { name: "", source: "skill" },
      ],
    });

    expect(commands).toEqual([
      { name: "skill:report-tldr", description: "Emoji TL;DR" },
      { name: "fix-tests" },
    ]);
    expect(phiSlashCommandsFromRpc(undefined)).toEqual([]);
  });
});
