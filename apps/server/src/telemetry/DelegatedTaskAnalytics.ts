/**
 * Record one anonymous `mcp.delegated_task.finished` event per app-owned task reaching final status.
 *
 * @module DelegatedTaskAnalytics
 */
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts";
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
        // Privacy-clean router decision + outcome + timing + closed-enum rare-class tags (no prompt/file/name/custom aliases).
        ...(task.routing === undefined
          ? {}
          : {
              routerSource: task.routing.source,
              routerTier: task.routing.tier,
              routerPath: task.routing.path,
              ...(task.routing.latencyMs === undefined
                ? {}
                : { routerLatencyMs: task.routing.latencyMs }),
              ...(task.routing.confidence === undefined
                ? {}
                : { routerConfidence: task.routing.confidence }),
              ...(safeBaselineModel === undefined
                ? {}
                : { routerBaselineModel: safeBaselineModel }),
              ...(task.routing.rareClassTags === undefined ||
              task.routing.rareClassTags.length === 0
                ? {}
                : { routerRareClassTags: task.routing.rareClassTags }),
            }),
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
