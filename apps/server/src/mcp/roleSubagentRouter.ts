import type {
  OrchestratorMcpTaskRole,
  ProviderOptionSelection,
  ServerProviderModel,
} from "@t3tools/contracts";

/** Maps a delegated task's semantic `role` to a catalog-validated model/effort when target.model is omitted. */
export type RoleRouterTier = "cheap" | "balanced" | "strong";

/** Only medium or high reasoning — never light/low or max/xhigh. */
export type RoleRouterEffort = "medium" | "high";

export interface RoleRouteRule {
  readonly tier: RoleRouterTier;
  readonly preferredEffort: RoleRouterEffort;
  readonly modelMatchers: ReadonlyArray<string>;
}

export interface RoleRouteDecision {
  readonly role: OrchestratorMcpTaskRole;
  readonly tier: RoleRouterTier;
  readonly model: string;
  readonly effort: RoleRouterEffort;
  readonly optionSelection: ProviderOptionSelection | undefined;
  readonly source: "role_rule";
}

export const DEFAULT_ROLE_ROUTE_RULES: Readonly<Record<OrchestratorMcpTaskRole, RoleRouteRule>> = {
  // Read-only research/exploration: Exowatt self-hosted Qwen on gateway ($0/tok hosted_vllm).
  research: {
    tier: "cheap",
    preferredEffort: "high",
    modelMatchers: ["exowatt/qwen4", "qwen4", "qwen-coder", "qwen"],
  },
  // Routine verification & test execution: Sonnet/Neon (no OpenAI models).
  test: {
    tier: "balanced",
    preferredEffort: "medium",
    modelMatchers: ["claude-sonnet-5-5", "claude-sonnet", "sonnet", "gemini-4-neon"],
  },
  // Mergeable code writing: Opus or Fable only (never OpenAI).
  implementation: {
    tier: "strong",
    preferredEffort: "high",
    modelMatchers: ["claude-opus-5-5", "claude-opus", "opus", "claude-fable-5-2", "fable"],
  },
  // General delegation: Sonnet/Neon balanced default (no OpenAI).
  general: {
    tier: "balanced",
    preferredEffort: "medium",
    modelMatchers: ["claude-sonnet-5-5", "claude-sonnet", "sonnet", "gemini-4-neon"],
  },
  // Independent review/critique: Opus or Fable.
  review: {
    tier: "strong",
    preferredEffort: "medium",
    modelMatchers: ["claude-opus-5-5", "claude-opus", "opus", "claude-fable-5-2", "fable"],
  },
  // Architecture & visual/product taste: Opus or Fable.
  design: {
    tier: "strong",
    preferredEffort: "high",
    modelMatchers: ["claude-opus-5-5", "claude-opus", "opus", "claude-fable-5-2", "fable"],
  },
};

const EFFORT_OPTION_IDS = new Set(["thinkingLevel", "reasoningEffort", "effort"]);
const ALLOWED_EFFORTS: ReadonlyArray<RoleRouterEffort> = ["medium", "high"];

function matchAdvertisedModel(
  models: ReadonlyArray<ServerProviderModel>,
  matchers: ReadonlyArray<string>,
): ServerProviderModel | undefined {
  for (const matcher of matchers) {
    const needle = matcher.toLowerCase();
    const exact = models.find((m) => m.slug.toLowerCase() === needle);
    if (exact !== undefined) return exact;
    const substring = models.find(
      (m) => m.slug.toLowerCase().includes(needle) || m.name.toLowerCase().includes(needle),
    );
    if (substring !== undefined) return substring;
  }
  return undefined;
}

function resolveEffortOption(
  model: ServerProviderModel,
  preferredEffort: RoleRouterEffort,
): ProviderOptionSelection | undefined {
  const descriptors = model.capabilities?.optionDescriptors;
  if (descriptors === undefined || descriptors.length === 0) return undefined;
  const effortDescriptor = descriptors.find((d) => EFFORT_OPTION_IDS.has(d.id));
  if (effortDescriptor === undefined || effortDescriptor.type !== "select") return undefined;
  const ids = effortDescriptor.options.map((opt) => opt.id);
  if (ids.includes(preferredEffort)) {
    return { id: effortDescriptor.id, value: preferredEffort };
  }
  // Never fall back to light/low/minimal/off or max/xhigh — only medium or high.
  for (const fallback of ALLOWED_EFFORTS) {
    if (ids.includes(fallback)) {
      return { id: effortDescriptor.id, value: fallback };
    }
  }
  return undefined;
}

/**
 * Returns a catalog-validated role route when `role` is set and `requestedModel` is omitted;
 * otherwise returns `undefined` so the caller inherits the parent model.
 * shortcut: static rules can under-route hard research or test briefs; add System-1 escalation once live rollout telemetry confirms under-routing rates.
 */
export function resolveRoleSubagentRoute(input: {
  readonly role: OrchestratorMcpTaskRole | undefined;
  readonly requestedModel: string | undefined;
  readonly advertisedModels: ReadonlyArray<ServerProviderModel>;
  readonly rules?: Readonly<Record<OrchestratorMcpTaskRole, RoleRouteRule>>;
}): RoleRouteDecision | undefined {
  if (input.role === undefined || input.requestedModel !== undefined) {
    return undefined;
  }
  if (input.advertisedModels.length === 0) {
    return undefined;
  }
  const rules = input.rules ?? DEFAULT_ROLE_ROUTE_RULES;
  const rule = rules[input.role];
  const matched = matchAdvertisedModel(input.advertisedModels, rule.modelMatchers);
  if (matched === undefined) {
    return undefined;
  }
  return {
    role: input.role,
    tier: rule.tier,
    model: matched.slug,
    effort: rule.preferredEffort,
    optionSelection: resolveEffortOption(matched, rule.preferredEffort),
    source: "role_rule",
  };
}

/** Off by default until explicitly enabled via `P3_ROLE_SUBAGENT_ROUTER=1`. */
export function isRoleSubagentRouterEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const raw = env.P3_ROLE_SUBAGENT_ROUTER?.trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "on";
}
