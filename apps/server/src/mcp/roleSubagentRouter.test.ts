import { assert, describe, it } from "@effect/vitest";
import type { ServerProviderModel } from "@t3tools/contracts";

import {
  DEFAULT_ROLE_ROUTE_RULES,
  DEFAULT_SYSTEM1_ROUTER_URL,
  isModelAllowedBySubagentPolicy,
  isRoleSubagentRouterEnabled,
  MIN_SYSTEM1_CONFIDENCE,
  parseSubagentModelPolicy,
  readRoleSubagentRouterConfig,
  resolveRoleSubagentRoute,
  resolveSystem1SubagentRoute,
  toSubagentRoutingMetadata,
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
  it("routes research to hosted Qwen4 at high effort, mergeable code/review/design to Opus/Fable, test/general to Sonnet, and never picks OpenAI", () => {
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

  it("never overrides an explicit requestedModel pin or a subagent default model pin", async () => {
    assert.isUndefined(
      resolveRoleSubagentRoute({
        role: "research",
        requestedModel: "exowatt-1m/claude-opus-5-5",
        advertisedModels: EXOWATT_CATALOG,
      }),
    );

    let called = false;
    const trackingFetch: typeof fetch = async () => {
      called = true;
      return new Response("{}", { status: 200 });
    };
    const pinnedDefault = await resolveSystem1SubagentRoute({
      task: "Find all callers of resolveTarget.",
      role: "research",
      requestedModel: undefined,
      advertisedModels: EXOWATT_CATALOG,
      policy: { defaultModel: "exowatt-1m/claude-opus-5-5:high", allow: [] },
      endpointUrl: "https://router-s1.dev.exowatt.com",
      fetchImpl: trackingFetch,
    });
    assert.isUndefined(pinnedDefault);
    assert.isFalse(called);
  });

  it("respects subagent model allow-lists (including globs, level pins, and settings parsing)", async () => {
    assert.isTrue(isModelAllowedBySubagentPolicy("exowatt/qwen4", "high", ["exowatt/*"]));
    assert.isFalse(
      isModelAllowedBySubagentPolicy("exowatt/qwen4", "high", ["exowatt-1m/claude-opus-*"]),
    );
    assert.isTrue(
      isModelAllowedBySubagentPolicy("exowatt-1m/claude-opus-5-5", "high", [
        "exowatt-1m/claude-opus-*:medium|high",
      ]),
    );
    assert.isFalse(
      isModelAllowedBySubagentPolicy("exowatt-1m/claude-opus-5-5", "high", [
        "exowatt-1m/claude-opus-*:medium",
      ]),
    );
    assert.isFalse(
      isModelAllowedBySubagentPolicy("exowatt-1m/claude-opus-5-5", undefined, [
        "exowatt-1m/claude-opus-*:medium",
      ]),
    );
    assert.deepEqual(
      parseSubagentModelPolicy(
        JSON.stringify({
          subagents: {
            models: { default: "exowatt-1m/claude-fable-5-2:high", allow: ["exowatt/qwen4"] },
          },
        }),
        {},
      ),
      { defaultModel: "exowatt-1m/claude-fable-5-2:high", allow: ["exowatt/qwen4"] },
    );

    const fakeFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          model: "p3-router-s1-r1",
          tier: "cheap",
          effort: "high",
          path: "single",
          confidence: 0.92,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    const blocked = await resolveSystem1SubagentRoute({
      task: "List files in src/mcp",
      role: "research",
      requestedModel: undefined,
      advertisedModels: EXOWATT_CATALOG,
      policy: { allow: ["exowatt-1m/claude-opus-5-5"] },
      endpointUrl: "https://router-s1.dev.exowatt.com",
      fetchImpl: fakeFetch,
    });
    assert.isUndefined(blocked);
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

  it("never picks an OpenAI model masquerading via display name and merges project settings over global", () => {
    const sneakyCatalog = [
      makeModel("openai-codex/gpt-6.1-sol", "Sonnet-compatible endpoint"),
      makeModel("exowatt-1m/claude-sonnet-5-5", "Claude Sonnet 5.5"),
    ];
    const picked = resolveRoleSubagentRoute({
      role: "test",
      requestedModel: undefined,
      advertisedModels: sneakyCatalog,
    });
    assert.equal(picked?.model, "exowatt-1m/claude-sonnet-5-5");

    const merged = parseSubagentModelPolicy(
      JSON.stringify({ subagents: { models: { allow: ["exowatt/qwen4"] } } }),
      {},
      JSON.stringify({
        subagents: {
          models: {
            default: "exowatt-1m/claude-opus-5-5:high",
            allow: ["exowatt-1m/claude-opus-*"],
          },
        },
      }),
    );
    assert.deepEqual(merged, {
      defaultModel: "exowatt-1m/claude-opus-5-5:high",
      allow: ["exowatt-1m/claude-opus-*"],
    });
  });

  it("never emits light/low or max/xhigh reasoning effort and refuses cheap research if high is unavailable", () => {
    const mediumOnlyQwen = [makeModel("exowatt/qwen4", "Qwen 4", ["low", "medium", "max"])];
    // Qwen4 research must stay on `high` effort (never drop to medium/low).
    assert.isUndefined(
      resolveRoleSubagentRoute({
        role: "research",
        requestedModel: undefined,
        advertisedModels: mediumOnlyQwen,
      }),
    );

    const mediumOnlySonnet = [
      makeModel("exowatt-1m/claude-sonnet-5-5", "Sonnet 5.5", ["low", "medium", "max"]),
    ];
    const sonnetDecision = resolveRoleSubagentRoute({
      role: "test",
      requestedModel: undefined,
      advertisedModels: mediumOnlySonnet,
    });
    assert.equal(sonnetDecision?.model, "exowatt-1m/claude-sonnet-5-5");
    assert.deepEqual(sonnetDecision?.optionSelection, { id: "thinkingLevel", value: "medium" });

    // A model advertising only low/max/xhigh (neither medium nor high) is declined cleanly.
    const extremeOnlyCatalog = [
      makeModel("exowatt-1m/claude-sonnet-5-5", "Sonnet 5.5", ["low", "max", "xhigh"]),
    ];
    assert.isUndefined(
      resolveRoleSubagentRoute({
        role: "test",
        requestedModel: undefined,
        advertisedModels: extremeOnlyCatalog,
      }),
    );
  });

  it("uses System-1 judgment model response to escalate risky research and builds privacy-clean routing metadata", async () => {
    const calls: Array<{ url: string; body: string }> = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), body: String(init?.body ?? "") });
      return new Response(
        JSON.stringify({
          model: "p3-router-s1-r1",
          tier: "strong",
          effort: "high",
          path: "cascade",
          confidence: 0.88,
          min_confidence: 0.72,
          rare_class_tags: ["blast_radius_high", "stateful_root_cause", "unapproved_freeform_tag"],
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
      path: "single",
      optionSelection: { id: "thinkingLevel", value: "high" },
      source: "system1",
      confidence: 0.88,
      minConfidence: 0.72,
      rareClassTags: ["blast_radius_high", "stateful_root_cause"],
      reasons: ["s1_escalate_blast_radius=0.80"],
      latencyMs: 175.4,
    });

    const meta = toSubagentRoutingMetadata(decision!, "exowatt-1m/claude-opus-5-5");
    assert.deepEqual(meta, {
      source: "system1",
      tier: "strong",
      path: "single",
      attribution: "attributed",
      latencyMs: 175,
      confidence: 0.88,
      rareClassTags: ["blast_radius_high", "stateful_root_cause"],
      baselineModel: "exowatt-1m/claude-opus-5-5",
    });
  });

  it("fails open when System-1 is down, errors, reports an unapproved model, or is unsure", async () => {
    const downFetch: typeof fetch = async () => {
      throw new Error("ECONNREFUSED");
    };
    assert.isUndefined(
      await resolveSystem1SubagentRoute({
        task: "Find all callers of resolveTarget.",
        role: "research",
        requestedModel: undefined,
        advertisedModels: EXOWATT_CATALOG,
        endpointUrl: "https://router-s1.dev.exowatt.com",
        fetchImpl: downFetch,
      }),
    );

    const status503Fetch: typeof fetch = async () => new Response("unavailable", { status: 503 });
    assert.isUndefined(
      await resolveSystem1SubagentRoute({
        task: "Find all callers of resolveTarget.",
        role: "research",
        requestedModel: undefined,
        advertisedModels: EXOWATT_CATALOG,
        endpointUrl: "https://router-s1.dev.exowatt.com",
        fetchImpl: status503Fetch,
      }),
    );

    const wrongModelFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          model: "untested-router-v99",
          tier: "cheap",
          effort: "high",
          path: "single",
          confidence: 0.99,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    assert.isUndefined(
      await resolveSystem1SubagentRoute({
        task: "Find callers.",
        role: "research",
        requestedModel: undefined,
        advertisedModels: EXOWATT_CATALOG,
        endpointUrl: "https://router-s1.dev.exowatt.com",
        fetchImpl: wrongModelFetch,
      }),
    );

    const unsureFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          model: "p3-router-s1-r1",
          tier: "cheap",
          effort: "high",
          path: "single",
          confidence: MIN_SYSTEM1_CONFIDENCE - 0.1,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    assert.isUndefined(
      await resolveSystem1SubagentRoute({
        task: "Ambiguous task",
        role: "research",
        requestedModel: undefined,
        advertisedModels: EXOWATT_CATALOG,
        endpointUrl: "https://router-s1.dev.exowatt.com",
        fetchImpl: unsureFetch,
      }),
    );
  });

  it("sends the router key only when one is set, and a rejected key falls back silently", async () => {
    const FAKE_KEY = "fake-router-key-for-tests";
    const authHeaders: Array<string | null> = [];
    const judge =
      (status: number): typeof fetch =>
      async (_input, init) => {
        authHeaders.push(new Headers(init?.headers).get("Authorization"));
        return status === 200
          ? new Response(
              JSON.stringify({
                model: "p3-router-s1-r1",
                tier: "cheap",
                effort: "high",
                path: "single",
                confidence: 0.9,
              }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            )
          : new Response("unauthorized", { status });
      };
    const route = (fetchImpl: typeof fetch, apiKey: string | undefined) =>
      resolveSystem1SubagentRoute({
        task: "Find all callers of resolveTarget.",
        role: "research",
        requestedModel: undefined,
        advertisedModels: EXOWATT_CATALOG,
        endpointUrl: DEFAULT_SYSTEM1_ROUTER_URL,
        apiKey,
        fetchImpl,
      });

    const withKey = await route(judge(200), FAKE_KEY);
    assert.equal(withKey?.model, "exowatt/qwen4");
    const withoutKey = await route(judge(200), undefined);
    assert.equal(withoutKey?.model, "exowatt/qwen4");
    assert.isUndefined(await route(judge(401), FAKE_KEY));
    assert.deepEqual(authHeaders, [`Bearer ${FAKE_KEY}`, null, `Bearer ${FAKE_KEY}`]);
    assert.notInclude(JSON.stringify(withKey), FAKE_KEY);
    assert.notInclude(JSON.stringify(toSubagentRoutingMetadata(withKey!, undefined)), FAKE_KEY);

    assert.equal(
      readRoleSubagentRouterConfig({ env: { P3_SYSTEM1_ROUTER_API_KEY: ` ${FAKE_KEY} ` } }).apiKey,
      FAKE_KEY,
    );
    assert.isUndefined(readRoleSubagentRouterConfig({ env: {} }).apiKey);
  });

  it("is ON by default in production and either explicit off-switch (ServerSettings OR env) wins", () => {
    const defaultProd = readRoleSubagentRouterConfig({ env: {}, settingsEnabled: true });
    assert.isTrue(defaultProd.enabled);
    assert.equal(defaultProd.system1Url, DEFAULT_SYSTEM1_ROUTER_URL);

    // ServerSettings off-switch disables routing even when env sets P3_ROLE_SUBAGENT_ROUTER=1.
    assert.isFalse(isRoleSubagentRouterEnabled({}, false));
    assert.isFalse(isRoleSubagentRouterEnabled({ P3_ROLE_SUBAGENT_ROUTER: "1" }, false));
    // Env kill-switch disables routing even when ServerSettings is true.
    assert.isFalse(isRoleSubagentRouterEnabled({ P3_ROLE_SUBAGENT_ROUTER: "0" }, true));
    assert.isFalse(isRoleSubagentRouterEnabled({ P3_ROLE_SUBAGENT_ROUTER: "off" }, true));
    // Explicit P3_ROLE_SUBAGENT_ROUTER=1 enables inside test harness when settingsEnabled=true.
    assert.isTrue(
      isRoleSubagentRouterEnabled({ VITEST: "true", P3_ROLE_SUBAGENT_ROUTER: "1" }, true),
    );
    assert.isFalse(isRoleSubagentRouterEnabled({ VITEST: "true" }, true));

    assert.isUndefined(
      readRoleSubagentRouterConfig({
        env: { P3_ROLE_SUBAGENT_ROUTER: "1", P3_SYSTEM1_ROUTER_URL: "off" },
        settingsEnabled: true,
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
