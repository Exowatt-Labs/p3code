import type {
  OrchestratorMcpTaskRole,
  ProviderOptionSelection,
  ServerProviderModel,
} from "@t3tools/contracts";

/** Maps a delegated task's semantic `role` (plus optional live System-1 judgment) to a catalog-validated model/effort. */
export type RoleRouterTier = "cheap" | "balanced" | "strong";

/** Only medium or high reasoning — never light/low or max/xhigh. */
export type RoleRouterEffort = "medium" | "high";

export type RoleRouterPath = "single" | "cascade";

export interface RoleRouteRule {
  readonly tier: RoleRouterTier;
  readonly preferredEffort: RoleRouterEffort;
  readonly modelMatchers: ReadonlyArray<string>;
}

export interface RoleRouteDecision {
  readonly role: OrchestratorMcpTaskRole | undefined;
  readonly tier: RoleRouterTier;
  readonly model: string;
  readonly effort: RoleRouterEffort;
  readonly path: RoleRouterPath;
  readonly optionSelection: ProviderOptionSelection | undefined;
  readonly source: "system1" | "role_rule";
  readonly reasons?: ReadonlyArray<string>;
  readonly latencyMs?: number;
}

export interface System1JudgeResponse {
  readonly model?: string;
  readonly tier: RoleRouterTier;
  readonly effort: RoleRouterEffort;
  readonly path: RoleRouterPath;
  readonly reasons?: ReadonlyArray<string>;
  readonly latency_ms?: number;
}

export const DEFAULT_SYSTEM1_ROUTER_URL = "https://router-s1.dev.exowatt.com";
const DEFAULT_SYSTEM1_TIMEOUT_MS = 1_200;

/** Tier-to-catalog matchers: hosted Qwen for cheap, Sonnet/Neon for balanced, Opus/Fable for strong (never OpenAI). */
export const TIER_MODEL_MATCHERS: Readonly<Record<RoleRouterTier, ReadonlyArray<string>>> = {
  cheap: ["exowatt/qwen4", "qwen4", "qwen-coder", "qwen"],
  balanced: ["claude-sonnet-5-5", "claude-sonnet", "sonnet", "gemini-4-neon"],
  strong: ["claude-opus-5-5", "claude-opus", "opus", "claude-fable-5-2", "fable"],
};

export const DEFAULT_ROLE_ROUTE_RULES: Readonly<Record<OrchestratorMcpTaskRole, RoleRouteRule>> = {
  // Read-only research/exploration: Exowatt self-hosted Qwen on gateway ($0/tok hosted_vllm).
  research: {
    tier: "cheap",
    preferredEffort: "high",
    modelMatchers: TIER_MODEL_MATCHERS.cheap,
  },
  // Routine verification & test execution: Sonnet/Neon (no OpenAI models).
  test: {
    tier: "balanced",
    preferredEffort: "medium",
    modelMatchers: TIER_MODEL_MATCHERS.balanced,
  },
  // Mergeable code writing: Opus or Fable only (never OpenAI).
  implementation: {
    tier: "strong",
    preferredEffort: "high",
    modelMatchers: TIER_MODEL_MATCHERS.strong,
  },
  // General delegation: Sonnet/Neon balanced default (no OpenAI).
  general: {
    tier: "balanced",
    preferredEffort: "medium",
    modelMatchers: TIER_MODEL_MATCHERS.balanced,
  },
  // Independent review/critique: Opus or Fable.
  review: {
    tier: "strong",
    preferredEffort: "medium",
    modelMatchers: TIER_MODEL_MATCHERS.strong,
  },
  // Architecture & visual/product taste: Opus or Fable.
  design: {
    tier: "strong",
    preferredEffort: "high",
    modelMatchers: TIER_MODEL_MATCHERS.strong,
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

function parseSystem1Judgment(raw: unknown): System1JudgeResponse | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const rec = raw as Record<string, unknown>;
  const tier = rec.tier;
  const effort = rec.effort;
  const path = rec.path;
  if (tier !== "cheap" && tier !== "balanced" && tier !== "strong") return undefined;
  if (effort !== "medium" && effort !== "high") return undefined;
  if (path !== "single" && path !== "cascade") return undefined;
  const reasons = Array.isArray(rec.reasons)
    ? rec.reasons.filter((r): r is string => typeof r === "string")
    : undefined;
  const latencyMs = typeof rec.latency_ms === "number" ? rec.latency_ms : undefined;
  const model = typeof rec.model === "string" ? rec.model : undefined;
  return {
    tier,
    effort,
    path,
    ...(model === undefined ? {} : { model }),
    ...(reasons === undefined ? {} : { reasons }),
    ...(latencyMs === undefined ? {} : { latency_ms: latencyMs }),
  };
}

/**
 * Pure programmatic fallback: maps `role` to a catalog-validated model/effort when `requestedModel`
 * is omitted; returns `undefined` to inherit the parent model when no rule matches.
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
    path: "single",
    optionSelection: resolveEffortOption(matched, rule.preferredEffort),
    source: "role_rule",
  };
}

/**
 * Calls our live System-1 judgment model (`POST /v1/judge`) with a strict timeout, mapping its
 * returned `(tier, effort, path)` against the provider's advertised catalog.
 * Fails open cleanly to `resolveRoleSubagentRoute` on timeout, network error, or catalog miss.
 */
export async function resolveSystem1SubagentRoute(input: {
  readonly task: string;
  readonly title?: string | undefined;
  readonly role: OrchestratorMcpTaskRole | undefined;
  readonly repo?: string | undefined;
  readonly requestedModel: string | undefined;
  readonly advertisedModels: ReadonlyArray<ServerProviderModel>;
  readonly endpointUrl?: string | undefined;
  readonly apiKey?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}): Promise<RoleRouteDecision | undefined> {
  if (input.requestedModel !== undefined || input.advertisedModels.length === 0) {
    return undefined;
  }
  const baseUrl = input.endpointUrl?.trim();
  const fallback = () =>
    resolveRoleSubagentRoute({
      role: input.role,
      requestedModel: input.requestedModel,
      advertisedModels: input.advertisedModels,
    });
  if (!baseUrl) {
    return fallback();
  }

  const fetchFn = input.fetchImpl ?? globalThis.fetch;
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    input.timeoutMs ?? DEFAULT_SYSTEM1_TIMEOUT_MS,
  );
  try {
    const url = `${baseUrl.replace(/\/+$/, "")}/v1/judge`;
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (input.apiKey) headers.Authorization = `Bearer ${input.apiKey}`;
    const response = await fetchFn(url, {
      method: "POST",
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        task: input.task.slice(0, 4_000),
        ...(input.title === undefined ? {} : { title: input.title.slice(0, 200) }),
        ...(input.role === undefined ? {} : { role: input.role }),
        ...(input.repo === undefined ? {} : { repo: input.repo }),
      }),
    });
    if (!response.ok) return fallback();
    const judged = parseSystem1Judgment(await response.json());
    if (judged === undefined) return fallback();
    const matched = matchAdvertisedModel(input.advertisedModels, TIER_MODEL_MATCHERS[judged.tier]);
    if (matched === undefined) return fallback();
    return {
      role: input.role,
      tier: judged.tier,
      model: matched.slug,
      effort: judged.effort,
      path: judged.path,
      optionSelection: resolveEffortOption(matched, judged.effort),
      source: "system1",
      ...(judged.reasons === undefined ? {} : { reasons: judged.reasons }),
      ...(judged.latency_ms === undefined ? {} : { latencyMs: judged.latency_ms }),
    };
  } catch {
    return fallback();
  } finally {
    clearTimeout(timeout);
  }
}

export interface RoleRouterRuntimeConfig {
  readonly enabled: boolean;
  readonly system1Url: string | undefined;
  readonly apiKey: string | undefined;
  readonly timeoutMs: number;
}

/** Off by default until `P3_ROLE_SUBAGENT_ROUTER=1` (or `P3_SYSTEM1_ROUTER_URL` is explicitly set). */
export function readRoleSubagentRouterConfig(
  env: Readonly<Record<string, string | undefined>> = globalThis.process.env,
): RoleRouterRuntimeConfig {
  const raw = env.P3_ROLE_SUBAGENT_ROUTER?.trim().toLowerCase();
  const explicitUrl = env.P3_SYSTEM1_ROUTER_URL?.trim();
  const enabled = raw === "1" || raw === "true" || raw === "on" || Boolean(explicitUrl);
  const disableS1 = explicitUrl === "off" || explicitUrl === "none" || explicitUrl === "0";
  const parsedTimeout = Number(env.P3_SYSTEM1_ROUTER_TIMEOUT_MS);
  return {
    enabled: enabled && raw !== "0" && raw !== "false" && raw !== "off",
    system1Url: disableS1 ? undefined : explicitUrl || DEFAULT_SYSTEM1_ROUTER_URL,
    apiKey: env.P3_SYSTEM1_ROUTER_API_KEY?.trim() || undefined,
    timeoutMs:
      Number.isFinite(parsedTimeout) && parsedTimeout >= 100
        ? parsedTimeout
        : DEFAULT_SYSTEM1_TIMEOUT_MS,
  };
}

export function isRoleSubagentRouterEnabled(
  env: Readonly<Record<string, string | undefined>> = globalThis.process.env,
): boolean {
  return readRoleSubagentRouterConfig(env).enabled;
}
