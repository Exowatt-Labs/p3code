import * as NodeOS from "node:os";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type {
  OrchestrationV2SubagentRouting,
  OrchestrationV2SubagentRoutingTag,
  OrchestratorMcpTaskRole,
  ProviderOptionSelection,
  ServerProviderModel,
} from "@t3tools/contracts";

/** Maps a delegated task's semantic `role` (plus live System-1 judgment) to a catalog-validated model/effort. */
export type RoleRouterTier = "cheap" | "balanced" | "strong";

/** Only medium or high reasoning — never light/low or max/xhigh (per Qwen4 high-vs-low A/B & policy). */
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
  readonly confidence?: number;
  readonly minConfidence?: number;
  readonly rareClassTags?: ReadonlyArray<OrchestrationV2SubagentRoutingTag>;
  readonly reasons?: ReadonlyArray<string>;
  readonly latencyMs?: number;
}

export interface System1JudgeResponse {
  readonly model: string;
  readonly tier: RoleRouterTier;
  readonly effort: RoleRouterEffort;
  readonly path: RoleRouterPath;
  readonly confidence: number;
  readonly min_confidence?: number;
  readonly rare_class_tags?: ReadonlyArray<OrchestrationV2SubagentRoutingTag>;
  readonly reasons?: ReadonlyArray<string>;
  readonly latency_ms?: number;
}

export interface SubagentModelPolicy {
  /** Explicit default model pin for unpinned subagents (`PHI_SUBAGENT_MODEL_DEFAULT` or settings `subagents.models.default`). */
  readonly defaultModel?: string;
  /** Allowed model glob patterns (`PHI_SUBAGENT_MODEL_ALLOW` or settings `subagents.models.allow`). Empty = unrestricted. */
  readonly allow: ReadonlyArray<string>;
}

export const DEFAULT_SYSTEM1_ROUTER_URL = "https://router-s1.dev.exowatt.com";
const DEFAULT_SYSTEM1_TIMEOUT_MS = 1_200;
/** Minimum calibrated confidence below which the router considers itself unsure and falls back to baseline. */
export const MIN_SYSTEM1_CONFIDENCE = 0.55;
/** Minimum per-head confidence floor below which the router considers itself unsure and falls back. */
export const MIN_SYSTEM1_HEAD_CONFIDENCE = 0.45;
/** Approved System-1 release validated by the kill test (`KILLTEST_REPORT.md`). */
export const APPROVED_SYSTEM1_MODEL = "p3-router-s1-r1";

const DISALLOWED_VENDOR_PATTERN = /\b(openai|gpt-)\b|openai-codex/iu;

const APPROVED_RARE_CLASS_TAGS: ReadonlySet<OrchestrationV2SubagentRoutingTag> = new Set([
  "stateful_root_cause",
  "multi_file_linked",
  "blast_radius_high",
]);

/** Tier-to-catalog matchers: self-hosted AWS gateway Qwen (`qwen4`) for cheap, Sonnet/Neon for balanced, Opus/Fable for strong (never OpenAI). */
const TIER_MODEL_MATCHERS: Readonly<Record<RoleRouterTier, ReadonlyArray<string>>> = {
  cheap: ["exowatt/qwen4", "qwen4"],
  balanced: ["claude-sonnet-5-5", "claude-sonnet", "sonnet", "gemini-4-neon"],
  strong: ["claude-opus-5-5", "claude-opus", "opus", "claude-fable-5-2", "fable"],
};

export const DEFAULT_ROLE_ROUTE_RULES: Readonly<Record<OrchestratorMcpTaskRole, RoleRouteRule>> = {
  // Read-only research/exploration: Exowatt self-hosted Qwen4 on AWS gateway ($0/tok hosted_vllm) @ high.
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

function globToRegExp(glob: string): RegExp {
  const escaped = glob
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/gu, "\\$&"))
    .join(".*");
  return new RegExp(`^${escaped}$`, "iu");
}

/**
 * Check whether `(modelSlug, effort)` satisfies Phi's subagent model allow-list grammar
 * (`provider/id`, `provider/id:level`, `provider/id:l1|l2`, `*` globs, or bare `id`).
 */
export function isModelAllowedBySubagentPolicy(
  modelSlug: string,
  effort: RoleRouterEffort | undefined,
  allowPatterns: ReadonlyArray<string>,
): boolean {
  if (allowPatterns.length === 0) return true;
  const slash = modelSlug.indexOf("/");
  const provider = slash >= 0 ? modelSlug.slice(0, slash) : "";
  const id = slash >= 0 ? modelSlug.slice(slash + 1) : modelSlug;

  for (const raw of allowPatterns) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const colon = trimmed.lastIndexOf(":");
    const hasLevels = colon > trimmed.lastIndexOf("/");
    const modelPart = hasLevels ? trimmed.slice(0, colon) : trimmed;
    const levels = hasLevels
      ? new Set(
          trimmed
            .slice(colon + 1)
            .split("|")
            .map((v) => v.trim())
            .filter(Boolean),
        )
      : undefined;
    if (levels !== undefined && (effort === undefined || !levels.has(effort))) {
      continue;
    }
    const pSlash = modelPart.indexOf("/");
    if (pSlash >= 0) {
      const pPat = globToRegExp(modelPart.slice(0, pSlash));
      const idPat = globToRegExp(modelPart.slice(pSlash + 1));
      if (pPat.test(provider) && idPat.test(id)) return true;
    } else {
      const idPat = globToRegExp(modelPart);
      if (idPat.test(id) || idPat.test(modelSlug)) return true;
    }
  }
  return false;
}

/**
 * Parse Phi's subagent model pin / allow-list policy by merging global settings, optional
 * project settings (`<cwd>/.pi/settings.json`, overriding global), and env vars on top
 * (`PHI_SUBAGENT_MODEL_DEFAULT`, `PHI_SUBAGENT_MODEL_ALLOW`).
 */
export function parseSubagentModelPolicy(
  settingsJson: string | undefined,
  env: Readonly<Record<string, string | undefined>> = globalThis.process.env,
  projectSettingsJson?: string | undefined,
): SubagentModelPolicy {
  const splitList = (value: string) =>
    value
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);

  const readLayer = (raw: string | undefined) => {
    let defaultModel: string | undefined;
    let allow: string[] | undefined;
    if (raw === undefined) return { defaultModel, allow };
    try {
      const parsed = JSON.parse(raw) as {
        readonly subagents?: {
          readonly models?: { readonly default?: unknown; readonly allow?: unknown };
        };
      };
      const models = parsed?.subagents?.models;
      if (typeof models?.default === "string" && models.default.trim().length > 0) {
        defaultModel = models.default.trim();
      }
      if (Array.isArray(models?.allow)) {
        allow = models.allow
          .filter((item): item is string => typeof item === "string")
          .flatMap(splitList);
      }
    } catch {
      // Malformed settings file layer is ignored cleanly.
    }
    return { defaultModel, allow };
  };

  const globalLayer = readLayer(settingsJson);
  const projectLayer = readLayer(projectSettingsJson);
  const envDefault = env.PHI_SUBAGENT_MODEL_DEFAULT?.trim();
  const envAllow = env.PHI_SUBAGENT_MODEL_ALLOW?.trim();
  const defaultModel =
    envDefault || projectLayer.defaultModel || globalLayer.defaultModel || undefined;
  const allow = envAllow ? splitList(envAllow) : (projectLayer.allow ?? globalLayer.allow ?? []);
  return {
    ...(defaultModel === undefined ? {} : { defaultModel }),
    allow,
  };
}

/** Effect-native reader for Phi's global + project subagent model policy (never fails). */
export const readSubagentModelPolicyEffect = Effect.fn(
  "roleSubagentRouter.readSubagentModelPolicy",
)(function* (
  cwd?: string | undefined,
  env: Readonly<Record<string, string | undefined>> = globalThis.process.env,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const agentDir = env.PI_CODING_AGENT_DIR?.trim() || path.join(NodeOS.homedir(), ".pi", "agent");
  const globalRaw = yield* fs
    .readFileString(path.join(agentDir, "settings.json"))
    .pipe(Effect.orElseSucceed(() => undefined));
  const projectRaw =
    cwd !== undefined && cwd.trim().length > 0
      ? yield* fs
          .readFileString(path.join(cwd, ".pi", "settings.json"))
          .pipe(Effect.orElseSucceed(() => undefined))
      : undefined;
  return parseSubagentModelPolicy(globalRaw, env, projectRaw);
});

/** Parse `provider/model[:effort]` from a pinned default policy string. */
export function parsePinnedDefaultModel(raw: string): {
  readonly model: string;
  readonly effort: string | undefined;
} {
  const trimmed = raw.trim();
  const colon = trimmed.lastIndexOf(":");
  const hasLevel = colon > trimmed.lastIndexOf("/");
  if (!hasLevel) return { model: trimmed, effort: undefined };
  return {
    model: trimmed.slice(0, colon),
    effort: trimmed.slice(colon + 1).trim() || undefined,
  };
}

function resolveEffortOption(
  model: ServerProviderModel,
  preferredEffort: RoleRouterEffort,
  requireExactHigh: boolean,
):
  | {
      readonly supported: true;
      readonly effort: RoleRouterEffort;
      readonly optionSelection: ProviderOptionSelection | undefined;
    }
  | { readonly supported: false } {
  const descriptors = model.capabilities?.optionDescriptors;
  if (descriptors === undefined || descriptors.length === 0) {
    return { supported: true, effort: preferredEffort, optionSelection: undefined };
  }
  const effortDescriptor = descriptors.find((d) => EFFORT_OPTION_IDS.has(d.id));
  if (effortDescriptor === undefined || effortDescriptor.type !== "select") {
    return { supported: true, effort: preferredEffort, optionSelection: undefined };
  }
  const ids = effortDescriptor.options.map((opt) => opt.id);
  if (ids.includes(preferredEffort)) {
    return {
      supported: true,
      effort: preferredEffort,
      optionSelection: { id: effortDescriptor.id, value: preferredEffort },
    };
  }
  // Qwen4 research must stay on `high` (never silently drop to medium/low; vLLM also rejects medium).
  if (requireExactHigh) {
    return { supported: false };
  }
  // Never fall back to light/low/minimal/off or max/xhigh — only medium or high.
  for (const fallback of ALLOWED_EFFORTS) {
    if (ids.includes(fallback)) {
      return {
        supported: true,
        effort: fallback,
        optionSelection: { id: effortDescriptor.id, value: fallback },
      };
    }
  }
  // Model advertises an effort selector with neither medium nor high -> decline routing.
  return { supported: false };
}

function matchAdvertisedModel(
  models: ReadonlyArray<ServerProviderModel>,
  matchers: ReadonlyArray<string>,
  preferredEffort: RoleRouterEffort,
  requireExactHigh: boolean,
  allowPatterns: ReadonlyArray<string>,
):
  | {
      readonly model: ServerProviderModel;
      readonly effort: RoleRouterEffort;
      readonly optionSelection: ProviderOptionSelection | undefined;
    }
  | undefined {
  // Never match OpenAI / GPT models or arbitrary custom aliases masquerading via display name.
  const eligible = models.filter((m) => !DISALLOWED_VENDOR_PATTERN.test(m.slug));
  const tryMatch = (candidate: ServerProviderModel) => {
    const eff = resolveEffortOption(candidate, preferredEffort, requireExactHigh);
    if (!eff.supported) return undefined;
    if (!isModelAllowedBySubagentPolicy(candidate.slug, eff.effort, allowPatterns)) {
      return undefined;
    }
    return { model: candidate, effort: eff.effort, optionSelection: eff.optionSelection };
  };

  for (const matcher of matchers) {
    const needle = matcher.toLowerCase();
    const exact = eligible.find((m) => m.slug.toLowerCase() === needle);
    if (exact !== undefined) {
      const resolved = tryMatch(exact);
      if (resolved !== undefined) return resolved;
    }
    // Match canonical slug only (never free-form display names that might hide another vendor).
    for (const candidate of eligible) {
      if (candidate.slug.toLowerCase().includes(needle)) {
        const resolved = tryMatch(candidate);
        if (resolved !== undefined) return resolved;
      }
    }
  }
  return undefined;
}

function parseSystem1Judgment(raw: unknown): System1JudgeResponse | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const rec = raw as Record<string, unknown>;
  // Require the approved kill-test model release and finite bounded confidence.
  if (rec.model !== APPROVED_SYSTEM1_MODEL) return undefined;
  const tier = rec.tier;
  const effort = rec.effort;
  const path = rec.path;
  if (tier !== "cheap" && tier !== "balanced" && tier !== "strong") return undefined;
  if (effort !== "medium" && effort !== "high") return undefined;
  if (path !== "single" && path !== "cascade") return undefined;
  if (
    typeof rec.confidence !== "number" ||
    !Number.isFinite(rec.confidence) ||
    rec.confidence < 0 ||
    rec.confidence > 1
  ) {
    return undefined;
  }
  const minConfidence =
    typeof rec.min_confidence === "number" &&
    Number.isFinite(rec.min_confidence) &&
    rec.min_confidence >= 0 &&
    rec.min_confidence <= 1
      ? rec.min_confidence
      : undefined;
  const rareClassTags = Array.isArray(rec.rare_class_tags)
    ? rec.rare_class_tags.filter(
        (t): t is OrchestrationV2SubagentRoutingTag =>
          typeof t === "string" &&
          APPROVED_RARE_CLASS_TAGS.has(t as OrchestrationV2SubagentRoutingTag),
      )
    : undefined;
  const reasons = Array.isArray(rec.reasons)
    ? rec.reasons.filter((r): r is string => typeof r === "string")
    : undefined;
  const latencyMs =
    typeof rec.latency_ms === "number" && Number.isFinite(rec.latency_ms) && rec.latency_ms >= 0
      ? rec.latency_ms
      : undefined;
  return {
    model: rec.model,
    tier,
    effort,
    path,
    confidence: rec.confidence,
    ...(minConfidence === undefined ? {} : { min_confidence: minConfidence }),
    ...(rareClassTags === undefined ? {} : { rare_class_tags: rareClassTags }),
    ...(reasons === undefined ? {} : { reasons }),
    ...(latencyMs === undefined ? {} : { latency_ms: latencyMs }),
  };
}

/**
 * Pure programmatic fallback: maps `role` to a catalog-validated model/effort when `requestedModel`
 * is omitted and no explicit subagent default pin is active; returns `undefined` to inherit the
 * parent model when no rule matches or when disallowed by the user's allow-list.
 */
export function resolveRoleSubagentRoute(input: {
  readonly role: OrchestratorMcpTaskRole | undefined;
  readonly requestedModel: string | undefined;
  readonly advertisedModels: ReadonlyArray<ServerProviderModel>;
  readonly policy?: SubagentModelPolicy | undefined;
  readonly rules?: Readonly<Record<OrchestratorMcpTaskRole, RoleRouteRule>>;
}): RoleRouteDecision | undefined {
  if (input.role === undefined || input.requestedModel !== undefined) {
    return undefined;
  }
  if (input.policy?.defaultModel !== undefined) {
    return undefined;
  }
  if (input.advertisedModels.length === 0) {
    return undefined;
  }
  const rules = input.rules ?? DEFAULT_ROLE_ROUTE_RULES;
  const rule = rules[input.role];
  const requireExactHigh = rule.tier === "cheap";
  const matched = matchAdvertisedModel(
    input.advertisedModels,
    rule.modelMatchers,
    requireExactHigh ? "high" : rule.preferredEffort,
    requireExactHigh,
    input.policy?.allow ?? [],
  );
  if (matched === undefined) {
    return undefined;
  }
  return {
    role: input.role,
    tier: rule.tier,
    model: matched.model.slug,
    effort: matched.effort,
    path: "single",
    optionSelection: matched.optionSelection,
    source: "role_rule",
  };
}

/**
 * Queries the System-1 judgment service with a strict timeout; returns `undefined` (pre-router baseline)
 * on explicit model/default pins, allow-list rejection, outage, timeout, or low confidence.
 */
export async function resolveSystem1SubagentRoute(input: {
  readonly task: string;
  readonly title?: string | undefined;
  readonly role: OrchestratorMcpTaskRole | undefined;
  readonly repo?: string | undefined;
  readonly requestedModel: string | undefined;
  readonly advertisedModels: ReadonlyArray<ServerProviderModel>;
  readonly policy?: SubagentModelPolicy | undefined;
  readonly endpointUrl?: string | undefined;
  readonly apiKey?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly minConfidence?: number | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}): Promise<RoleRouteDecision | undefined> {
  if (input.requestedModel !== undefined || input.advertisedModels.length === 0) {
    return undefined;
  }
  if (input.policy?.defaultModel !== undefined) {
    return undefined;
  }

  const baseUrl = input.endpointUrl?.trim();
  if (!baseUrl) {
    return resolveRoleSubagentRoute({
      role: input.role,
      requestedModel: input.requestedModel,
      advertisedModels: input.advertisedModels,
      policy: input.policy,
    });
  }

  const fetchFn = input.fetchImpl ?? globalThis.fetch;
  const minConf = input.minConfidence ?? MIN_SYSTEM1_CONFIDENCE;
  try {
    const url = `${baseUrl.replace(/\/+$/, "")}/v1/judge`;
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (input.apiKey) headers.Authorization = `Bearer ${input.apiKey}`;
    const response = await fetchFn(url, {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(input.timeoutMs ?? DEFAULT_SYSTEM1_TIMEOUT_MS),
      body: JSON.stringify({
        task: input.task.slice(0, 4_000),
        ...(input.title === undefined ? {} : { title: input.title.slice(0, 200) }),
        ...(input.role === undefined ? {} : { role: input.role }),
        ...(input.repo === undefined ? {} : { repo: input.repo }),
      }),
    });
    if (!response.ok) return undefined;
    const judged = parseSystem1Judgment(await response.json());
    if (judged === undefined) return undefined;
    // Unsure check: require both mean confidence and per-head min_confidence (when reported) to clear the floor.
    if (judged.confidence < minConf) return undefined;
    if (
      judged.min_confidence !== undefined &&
      judged.min_confidence < MIN_SYSTEM1_HEAD_CONFIDENCE
    ) {
      return undefined;
    }
    // Enforce Goal 4 invariants:
    // - Qwen4 (`cheap`) research stays at `high` effort (per high-vs-low A/B test).
    // - Single-child delegation executes `single` only (do not record unexecuted `cascade`).
    const requireExactHigh = judged.tier === "cheap";
    const effectiveEffort: RoleRouterEffort = requireExactHigh ? "high" : judged.effort;
    const matched = matchAdvertisedModel(
      input.advertisedModels,
      TIER_MODEL_MATCHERS[judged.tier],
      effectiveEffort,
      requireExactHigh,
      input.policy?.allow ?? [],
    );
    if (matched === undefined) return undefined;
    return {
      role: input.role,
      tier: judged.tier,
      model: matched.model.slug,
      effort: matched.effort,
      path: "single",
      optionSelection: matched.optionSelection,
      source: "system1",
      confidence: judged.confidence,
      ...(judged.min_confidence === undefined ? {} : { minConfidence: judged.min_confidence }),
      ...(judged.rare_class_tags === undefined ? {} : { rareClassTags: judged.rare_class_tags }),
      ...(judged.reasons === undefined ? {} : { reasons: judged.reasons }),
      ...(judged.latency_ms === undefined ? {} : { latencyMs: judged.latency_ms }),
    };
  } catch {
    return undefined;
  }
}

export function toSubagentRoutingMetadata(
  decision: RoleRouteDecision,
  baselineModel: string | undefined,
): OrchestrationV2SubagentRouting {
  return {
    source: decision.source,
    tier: decision.tier,
    path: decision.path,
    ...(decision.latencyMs === undefined
      ? {}
      : { latencyMs: Math.max(0, Math.round(decision.latencyMs)) }),
    ...(decision.confidence === undefined ? {} : { confidence: decision.confidence }),
    ...(decision.rareClassTags !== undefined && decision.rareClassTags.length > 0
      ? { rareClassTags: [...decision.rareClassTags] }
      : {}),
    ...(baselineModel !== undefined && baselineModel.trim().length > 0
      ? { baselineModel: baselineModel.trim() }
      : {}),
  };
}

export interface RoleRouterRuntimeConfig {
  readonly enabled: boolean;
  readonly system1Url: string | undefined;
  readonly apiKey: string | undefined;
  readonly timeoutMs: number;
}

/**
 * ON by default for P3 Code subagent orchestration.
 * Either explicit off-switch disables routing: ServerSettings (`exowattSubagentRouterEnabled: false`)
 * OR env (`P3_ROLE_SUBAGENT_ROUTER=0`). Never affects a thread's own model.
 */
export function readRoleSubagentRouterConfig(options?: {
  readonly settingsEnabled?: boolean | undefined;
  readonly env?: Readonly<Record<string, string | undefined>>;
}): RoleRouterRuntimeConfig {
  const env = options?.env ?? globalThis.process.env;
  const raw = env.P3_ROLE_SUBAGENT_ROUTER?.trim().toLowerCase();
  const envOff = raw === "0" || raw === "false" || raw === "off";
  const envOn = raw === "1" || raw === "true" || raw === "on";
  const isTestEnv = env.VITEST === "true" || env.NODE_ENV === "test";
  const settingsEnabled = options?.settingsEnabled ?? true;
  // Either explicit off-switch (ServerSettings=false OR env=0) wins!
  const enabled =
    envOff || !settingsEnabled ? false : envOn ? true : isTestEnv ? false : settingsEnabled;

  const explicitUrl = env.P3_SYSTEM1_ROUTER_URL?.trim();
  const disableS1 = explicitUrl === "off" || explicitUrl === "none" || explicitUrl === "0";
  const parsedTimeout = Number(env.P3_SYSTEM1_ROUTER_TIMEOUT_MS);
  return {
    enabled,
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
  settingsEnabled = true,
): boolean {
  return readRoleSubagentRouterConfig({ env, settingsEnabled }).enabled;
}
