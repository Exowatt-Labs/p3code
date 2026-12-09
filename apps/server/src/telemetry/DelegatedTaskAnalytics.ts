/**
 * Record one anonymous `mcp.delegated_task.finished` event per app-owned task reaching final status.
 *
 * @module DelegatedTaskAnalytics
 */
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2SubagentRouting,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as AnalyticsService from "./AnalyticsService.ts";
import { catalogModelLabel, crossProvider, providerDimensions } from "./ProviderDimensions.ts";

// Built-in Exowatt gateway models routed by System-1 that aren't in the vendor manifest.
const APPROVED_ROUTER_MODELS: ReadonlySet<string> = new Set([
  "exowatt/qwen4",
  "qwen4",
  "exowatt-1m/claude-opus-5-5",
  "claude-opus-5-5",
  "exowatt-1m/claude-fable-5-2",
  "claude-fable-5-2",
  "exowatt-1m/claude-sonnet-5-5",
  "claude-sonnet-5-5",
  "exowatt/gemini-4-neon",
  "gemini-4-neon",
]);

const EFFORT_SUFFIX_PATTERN = /(?::|\s+)(?:off|minimal|low|medium|high|xhigh|max)$/iu;

function normalizeRouterModelId(raw: string): string {
  return raw.trim().replace(EFFORT_SUFFIX_PATTERN, "").trim();
}

export function safeTelemetryModel(
  providers: ReadonlyArray<Parameters<typeof catalogModelLabel>[0][number]>,
  model: string | null | undefined,
): string | undefined {
  if (!model) return undefined;
  const trimmed = model.trim();
  if (!trimmed) return undefined;
  const normalized = normalizeRouterModelId(trimmed);
  const fromCatalog =
    catalogModelLabel(providers, trimmed) ??
    (normalized !== trimmed ? catalogModelLabel(providers, normalized) : undefined);
  if (fromCatalog !== undefined) return fromCatalog;
  return APPROVED_ROUTER_MODELS.has(normalized.toLowerCase())
    ? normalized.toLowerCase()
    : undefined;
}

export interface RouterTelemetryProperties {
  readonly routerSource: OrchestrationV2SubagentRouting["source"];
  readonly routerTier: OrchestrationV2SubagentRouting["tier"];
  readonly routerPath: OrchestrationV2SubagentRouting["path"];
  readonly routerAttribution: "attributed" | "unattributed";
  readonly routerTrainingEligible: boolean;
  readonly routerUnattributedReason?: OrchestrationV2SubagentRouting["unattributedReason"];
  readonly routerLatencyMs?: number;
  readonly routerConfidence?: number;
  readonly routerBaselineModel?: string;
  readonly routerRareClassTags?: ReadonlyArray<string>;
}

export interface RouterTelemetrySummary {
  readonly totalRouted: number;
  readonly attributedCount: number;
  readonly unattributedCount: number;
  readonly unattributedShare: number;
  readonly trainingEligibleCount: number;
  readonly unattributedByReason: Readonly<Record<string, number>>;
}

/**
 * Build the privacy-clean telemetry payload for a routed subagent.
 * Unattributed rows (`attribution === "unattributed"`) are explicitly marked
 * `routerTrainingEligible: false` so offline training and replay pipelines skip them.
 */
export function buildRouterTelemetryProperties(
  routing: OrchestrationV2SubagentRouting,
  safeBaselineModel: string | undefined,
): RouterTelemetryProperties {
  const attribution = routing.attribution ?? "attributed";
  const trainingEligible = attribution === "attributed";
  return {
    routerSource: routing.source,
    routerTier: routing.tier,
    routerPath: routing.path,
    routerAttribution: attribution,
    routerTrainingEligible: trainingEligible,
    ...(attribution === "unattributed" && routing.unattributedReason !== undefined
      ? { routerUnattributedReason: routing.unattributedReason }
      : {}),
    ...(routing.latencyMs === undefined ? {} : { routerLatencyMs: routing.latencyMs }),
    ...(routing.confidence === undefined ? {} : { routerConfidence: routing.confidence }),
    ...(safeBaselineModel === undefined ? {} : { routerBaselineModel: safeBaselineModel }),
    ...(routing.rareClassTags === undefined || routing.rareClassTags.length === 0
      ? {}
      : { routerRareClassTags: routing.rareClassTags }),
  };
}

/** True iff a recorded router telemetry event is unambiguously attributed and eligible for training/replay. */
export function isRouterTelemetryTrainingEligible(
  record: Readonly<Record<string, unknown>>,
): boolean {
  if (record.routerAttribution === "unattributed" || record.routerTrainingEligible === false) {
    return false;
  }
  return record.routerSource === "system1" || record.routerSource === "role_rule";
}

/** Summarize routed telemetry records, including the unattributed share to inform upstream Phi correlation priority. */
export function summarizeRouterTelemetry(
  records: ReadonlyArray<Readonly<Record<string, unknown>>>,
): RouterTelemetrySummary {
  let totalRouted = 0;
  let attributedCount = 0;
  let unattributedCount = 0;
  let trainingEligibleCount = 0;
  const unattributedByReason: Record<string, number> = {};

  for (const record of records) {
    if (record.routerSource !== "system1" && record.routerSource !== "role_rule") continue;
    totalRouted += 1;
    if (record.routerAttribution === "unattributed" || record.routerTrainingEligible === false) {
      unattributedCount += 1;
      const reason =
        typeof record.routerUnattributedReason === "string"
          ? record.routerUnattributedReason
          : "unknown";
      unattributedByReason[reason] = (unattributedByReason[reason] ?? 0) + 1;
    } else {
      attributedCount += 1;
      if (isRouterTelemetryTrainingEligible(record)) {
        trainingEligibleCount += 1;
      }
    }
  }

  return {
    totalRouted,
    attributedCount,
    unattributedCount,
    unattributedShare: totalRouted === 0 ? 0 : unattributedCount / totalRouted,
    trainingEligibleCount,
    unattributedByReason,
  };
}

type SubagentEvent = Extract<OrchestrationV2DomainEvent, { readonly type: "subagent.updated" }>;

const FINAL_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const analytics = yield* AnalyticsService.AnalyticsService;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  // A task can be re-reported with the same final status; count it once per process.
  const reported = new Set<string>();

  // Runs for every subagent update; most return early, so avoid a span per event.
  const onSubagent = Effect.fnUntraced(
    function* (event: SubagentEvent) {
      const task = event.payload;
      if (!FINAL_STATUSES.has(task.status)) return;
      if (task.origin !== "app_owned" && task.routing === undefined) return;
      if (reported.has(task.id)) return;
      const parent = yield* orchestrator.getThreadShell(task.threadId);
      const providers = yield* registry.getProviders;
      const parentDimensions =
        parent === null
          ? { provider: "unknown" }
          : providerDimensions(providers, parent.modelSelection);
      const child = providerDimensions(providers, {
        instanceId: task.providerInstanceId,
        model: task.model ?? "",
      });
      const cross = crossProvider(parentDimensions.provider, child.provider);
      const durationSeconds =
        task.startedAt !== null && task.completedAt !== null
          ? Math.max(
              0,
              Math.round(
                (DateTime.toEpochMillis(task.completedAt) -
                  DateTime.toEpochMillis(task.startedAt)) /
                  1000,
              ),
            )
          : undefined;
      const safeTargetModel = child.model ?? safeTelemetryModel(providers, task.model);
      const safeBaselineModel =
        task.routing?.baselineModel === undefined
          ? undefined
          : (providerDimensions(providers, {
              instanceId: task.providerInstanceId,
              model: task.routing.baselineModel,
            }).model ?? safeTelemetryModel(providers, task.routing.baselineModel));
      const eventName =
        task.origin === "app_owned" ? "mcp.delegated_task.finished" : "subagent.routed.finished";
      yield* analytics.record(eventName, {
        status: task.status,
        origin: task.origin,
        callerProvider: parentDimensions.provider,
        ...(parentDimensions.model === undefined ? {} : { callerModel: parentDimensions.model }),
        targetProvider: child.provider,
        ...(safeTargetModel === undefined ? {} : { targetModel: safeTargetModel }),
        ...(cross === undefined ? {} : { crossProvider: cross }),
        ...(task.completionWake === undefined ? {} : { completionWake: task.completionWake }),
        ...(durationSeconds === undefined ? {} : { durationSeconds }),
        // Privacy-clean router decision + outcome + timing + closed-enum rare-class tags + attribution (no prompt/file/name/custom aliases).
        ...(task.routing === undefined
          ? {}
          : buildRouterTelemetryProperties(task.routing, safeBaselineModel)),
      });
      // Only after recording: a failed lookup leaves the next final update to report it.
      reported.add(task.id);
    },
    (effect) => effect.pipe(Effect.ignoreCause),
  );

  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
      event.type === "subagent.updated" ? onSubagent(event) : Effect.void,
    ),
  );
});

export const layer = Layer.effectDiscard(make);
