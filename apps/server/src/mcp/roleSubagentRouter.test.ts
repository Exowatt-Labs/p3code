import { assert, describe, it } from "@effect/vitest";
import type { ServerProviderModel } from "@t3tools/contracts";

import {
  DEFAULT_ROLE_ROUTE_RULES,
  isRoleSubagentRouterEnabled,
  resolveRoleSubagentRoute,
} from "./roleSubagentRouter.ts";

function makeModel(
  slug: string,
  name: string,
  efforts: ReadonlyArray<string> = ["low", "medium", "high"],
): ServerProviderModel {
  return {
    slug,
    name,
    isCustom: false,
    capabilities: {
      optionDescriptors: [
        {
          id: "thinkingLevel",
          label: "Thinking",
          type: "select",
          options: efforts.map((id) => ({ id, label: id })),
        },
      ],
    },
  };
}

const EXOWATT_CATALOG: ReadonlyArray<ServerProviderModel> = [
  makeModel("exowatt-1m/claude-opus-5-5", "Claude Opus 5.5", ["low", "medium", "high", "xhigh"]),
  makeModel("exowatt-1m/claude-fable-5-2", "Claude Fable 5.2", ["low", "medium", "high"]),
  makeModel("openai-codex/gpt-6.1-sol", "GPT-6.1 Sol", ["low", "medium", "high"]),
  makeModel("openai-codex/gpt-6-luna", "GPT-6 Luna", ["low", "medium", "high"]),
  makeModel("exowatt/gemini-4-neon", "Gemini 4 Neon", ["low", "medium", "high"]),
];

describe("roleSubagentRouter", () => {
  it("routes all 6 semantic roles to expected tiers and catalog models when target.model is omitted", () => {
    const cases = [
      { role: "research", tier: "cheap", model: "openai-codex/gpt-6-luna", effort: "high" },
      {
        role: "implementation",
        tier: "balanced",
        model: "openai-codex/gpt-6.1-sol",
        effort: "medium",
      },
      { role: "test", tier: "balanced", model: "openai-codex/gpt-6.1-sol", effort: "medium" },
      { role: "general", tier: "balanced", model: "openai-codex/gpt-6.1-sol", effort: "medium" },
      { role: "review", tier: "strong", model: "exowatt-1m/claude-opus-5-5", effort: "medium" },
      { role: "design", tier: "strong", model: "exowatt-1m/claude-opus-5-5", effort: "medium" },
    ] as const;

    for (const c of cases) {
      const decision = resolveRoleSubagentRoute({
        role: c.role,
        requestedModel: undefined,
        advertisedModels: EXOWATT_CATALOG,
      });
      assert.deepEqual(decision, {
        role: c.role,
        tier: c.tier,
        model: c.model,
        effort: c.effort,
        optionSelection: { id: "thinkingLevel", value: c.effort },
        source: "role_rule",
      });
    }
  });

  it("never overrides an explicit requestedModel pin (e.g. multi-family council or user pin)", () => {
    const decision = resolveRoleSubagentRoute({
      role: "research",
      requestedModel: "exowatt-1m/claude-opus-5-5",
      advertisedModels: EXOWATT_CATALOG,
    });
    assert.isUndefined(decision);
  });

  it("returns undefined (inherits parent) when role is omitted or catalog has no matching model", () => {
    assert.isUndefined(
      resolveRoleSubagentRoute({
        role: undefined,
        requestedModel: undefined,
        advertisedModels: EXOWATT_CATALOG,
      }),
    );
    assert.isUndefined(
      resolveRoleSubagentRoute({
        role: "research",
        requestedModel: undefined,
        advertisedModels: [makeModel("custom/unknown-model", "Unknown Model")],
      }),
    );
    assert.isUndefined(
      resolveRoleSubagentRoute({
        role: "research",
        requestedModel: undefined,
        advertisedModels: [],
      }),
    );
  });

  it("clamps preferred effort gracefully when target model only advertises a subset of levels", () => {
    const restrictedCatalog = [makeModel("exowatt/terra", "Terra", ["low", "medium"])];
    const decision = resolveRoleSubagentRoute({
      role: "research",
      requestedModel: undefined,
      advertisedModels: restrictedCatalog,
    });
    assert.equal(decision?.model, "exowatt/terra");
    assert.deepEqual(decision?.optionSelection, { id: "thinkingLevel", value: "medium" });
  });

  it("matches Anthropic-only provider catalogs cleanly (Haiku -> Sonnet -> Opus)", () => {
    const claudeCatalog = [
      makeModel("claude-opus-5-5", "Claude Opus 5.5"),
      makeModel("claude-sonnet-5-5", "Claude Sonnet 5.5"),
      makeModel("claude-haiku-5-5", "Claude Haiku 5.5"),
    ];
    assert.equal(
      resolveRoleSubagentRoute({
        role: "research",
        requestedModel: undefined,
        advertisedModels: claudeCatalog,
      })?.model,
      "claude-haiku-5-5",
    );
    assert.equal(
      resolveRoleSubagentRoute({
        role: "implementation",
        requestedModel: undefined,
        advertisedModels: claudeCatalog,
      })?.model,
      "claude-sonnet-5-5",
    );
    assert.equal(
      resolveRoleSubagentRoute({
        role: "review",
        requestedModel: undefined,
        advertisedModels: claudeCatalog,
      })?.model,
      "claude-opus-5-5",
    );
  });

  it("stays disabled by default until explicitly enabled via P3_ROLE_SUBAGENT_ROUTER", () => {
    assert.equal(isRoleSubagentRouterEnabled({}), false);
    assert.equal(isRoleSubagentRouterEnabled({ P3_ROLE_SUBAGENT_ROUTER: "0" }), false);
    assert.equal(isRoleSubagentRouterEnabled({ P3_ROLE_SUBAGENT_ROUTER: "false" }), false);
    assert.equal(isRoleSubagentRouterEnabled({ P3_ROLE_SUBAGENT_ROUTER: "1" }), true);
    assert.equal(isRoleSubagentRouterEnabled({ P3_ROLE_SUBAGENT_ROUTER: "true" }), true);
    assert.equal(isRoleSubagentRouterEnabled({ P3_ROLE_SUBAGENT_ROUTER: "ON" }), true);
    assert.deepEqual(Object.keys(DEFAULT_ROLE_ROUTE_RULES).toSorted(), [
      "design",
      "general",
      "implementation",
      "research",
      "review",
      "test",
    ]);
  });
});
