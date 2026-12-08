import { assert, describe, it } from "@effect/vitest";
import type { ServerProviderModel } from "@t3tools/contracts";

import {
  DEFAULT_ROLE_ROUTE_RULES,
  DEFAULT_SYSTEM1_ROUTER_URL,
  isRoleSubagentRouterEnabled,
  readRoleSubagentRouterConfig,
  resolveRoleSubagentRoute,
  resolveSystem1SubagentRoute,
} from "./roleSubagentRouter.ts";

function makeModel(
  slug: string,
  name: string,
  efforts: ReadonlyArray<string> = ["low", "medium", "high", "max"],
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
  makeModel("exowatt-1m/claude-opus-5-5", "Claude Opus 5.5", ["low", "medium", "high", "max"]),
  makeModel("exowatt-1m/claude-fable-5-2", "Claude Fable 5.2", ["low", "medium", "high", "max"]),
  makeModel("exowatt-1m/claude-sonnet-5-5", "Claude Sonnet 5.5", ["low", "medium", "high"]),
  makeModel("exowatt/qwen4", "Qwen 4 (Exowatt Hosted)", ["low", "medium", "high"]),
  makeModel("exowatt/gemini-4-neon", "Gemini 4 Neon", ["low", "medium", "high"]),
  makeModel("openai-codex/gpt-6.1-sol", "GPT-6.1 Sol", ["low", "medium", "high", "xhigh"]),
  makeModel("openai-codex/gpt-6-luna", "GPT-6 Luna", ["low", "medium", "high"]),
];

describe("roleSubagentRouter", () => {
  it("routes research to hosted Qwen, mergeable code/review/design to Opus/Fable, test/general to Sonnet, and never picks OpenAI", () => {
    const cases = [
      { role: "research", tier: "cheap", model: "exowatt/qwen4", effort: "high" },
      {
        role: "implementation",
        tier: "strong",
        model: "exowatt-1m/claude-opus-5-5",
        effort: "high",
      },
      { role: "test", tier: "balanced", model: "exowatt-1m/claude-sonnet-5-5", effort: "medium" },
      {
        role: "general",
        tier: "balanced",
        model: "exowatt-1m/claude-sonnet-5-5",
        effort: "medium",
      },
      { role: "review", tier: "strong", model: "exowatt-1m/claude-opus-5-5", effort: "medium" },
      { role: "design", tier: "strong", model: "exowatt-1m/claude-opus-5-5", effort: "high" },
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
        path: "single",
        optionSelection: { id: "thinkingLevel", value: c.effort },
        source: "role_rule",
      });
      assert.notInclude(decision?.model ?? "", "openai");
      assert.notInclude(decision?.model ?? "", "gpt-");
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

  it("falls back to Fable for implementation when Opus is absent from the catalog", () => {
    const fableOnlyCatalog = [makeModel("exowatt-1m/claude-fable-5-2", "Claude Fable 5.2")];
    const decision = resolveRoleSubagentRoute({
      role: "implementation",
      requestedModel: undefined,
      advertisedModels: fableOnlyCatalog,
    });
    assert.equal(decision?.model, "exowatt-1m/claude-fable-5-2");
    assert.deepEqual(decision?.optionSelection, { id: "thinkingLevel", value: "high" });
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
        advertisedModels: [makeModel("openai-codex/gpt-6-luna", "GPT-6 Luna")],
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

  it("never emits light/low or max/xhigh reasoning effort even if medium/high are unavailable", () => {
    const mediumOnlyCatalog = [makeModel("exowatt/qwen4", "Qwen 4", ["low", "medium", "max"])];
    const decision = resolveRoleSubagentRoute({
      role: "research",
      requestedModel: undefined,
      advertisedModels: mediumOnlyCatalog,
    });
    assert.equal(decision?.model, "exowatt/qwen4");
    assert.deepEqual(decision?.optionSelection, { id: "thinkingLevel", value: "medium" });

    const extremeOnlyCatalog = [makeModel("exowatt/qwen4", "Qwen 4", ["low", "max", "xhigh"])];
    const extremeDecision = resolveRoleSubagentRoute({
      role: "research",
      requestedModel: undefined,
      advertisedModels: extremeOnlyCatalog,
    });
    assert.isUndefined(extremeDecision?.optionSelection);
  });

  it("uses System-1 judgment model response to escalate risky research and select path", async () => {
    const calls: Array<{ url: string; body: string }> = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), body: String(init?.body ?? "") });
      return new Response(
        JSON.stringify({
          model: "p3-router-s1-r1",
          tier: "strong",
          effort: "high",
          path: "cascade",
          reasons: ["s1_escalate_blast_radius=0.80"],
          latency_ms: 175.4,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const decision = await resolveSystem1SubagentRoute({
      task: "Investigate live production RDS migration deadlock and auth leak.",
      role: "research",
      requestedModel: undefined,
      advertisedModels: EXOWATT_CATALOG,
      endpointUrl: "https://router-s1.dev.exowatt.com/",
      fetchImpl: fakeFetch,
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, "https://router-s1.dev.exowatt.com/v1/judge");
    assert.deepEqual(decision, {
      role: "research",
      tier: "strong",
      model: "exowatt-1m/claude-opus-5-5",
      effort: "high",
      path: "cascade",
      optionSelection: { id: "thinkingLevel", value: "high" },
      source: "system1",
      reasons: ["s1_escalate_blast_radius=0.80"],
      latencyMs: 175.4,
    });
  });

  it("fails open cleanly to static role rules when System-1 endpoint errors or times out", async () => {
    const failingFetch: typeof fetch = async () => {
      throw new Error("ECONNREFUSED");
    };
    const decision = await resolveSystem1SubagentRoute({
      task: "Find all callers of resolveTarget.",
      role: "research",
      requestedModel: undefined,
      advertisedModels: EXOWATT_CATALOG,
      endpointUrl: "https://router-s1.dev.exowatt.com",
      fetchImpl: failingFetch,
    });
    assert.equal(decision?.source, "role_rule");
    assert.equal(decision?.model, "exowatt/qwen4");
    assert.equal(decision?.effort, "high");
  });

  it("reads runtime config safely and defaults to disabled unless enabled", () => {
    assert.equal(isRoleSubagentRouterEnabled({}), false);
    assert.equal(isRoleSubagentRouterEnabled({ P3_ROLE_SUBAGENT_ROUTER: "0" }), false);
    assert.equal(isRoleSubagentRouterEnabled({ P3_ROLE_SUBAGENT_ROUTER: "1" }), true);
    assert.equal(
      isRoleSubagentRouterEnabled({ P3_SYSTEM1_ROUTER_URL: "https://router-s1.dev.exowatt.com" }),
      true,
    );
    assert.equal(
      isRoleSubagentRouterEnabled({
        P3_ROLE_SUBAGENT_ROUTER: "0",
        P3_SYSTEM1_ROUTER_URL: "https://router-s1.dev.exowatt.com",
      }),
      false,
    );
    assert.equal(
      readRoleSubagentRouterConfig({ P3_ROLE_SUBAGENT_ROUTER: "1" }).system1Url,
      DEFAULT_SYSTEM1_ROUTER_URL,
    );
    assert.isUndefined(
      readRoleSubagentRouterConfig({
        P3_ROLE_SUBAGENT_ROUTER: "1",
        P3_SYSTEM1_ROUTER_URL: "off",
      }).system1Url,
    );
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
