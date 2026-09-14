import type { OrchestrationThreadActivity, ThreadTokenUsageSnapshot } from "@t3tools/contracts";

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

type NullableContextWindowUsage = {
  readonly [Key in keyof ThreadTokenUsageSnapshot]: undefined extends ThreadTokenUsageSnapshot[Key]
    ? Exclude<ThreadTokenUsageSnapshot[Key], undefined> | null
    : ThreadTokenUsageSnapshot[Key];
};

export type ContextWindowSnapshot = NullableContextWindowUsage & {
  readonly remainingTokens: number | null;
  readonly usedPercentage: number | null;
  readonly remainingPercentage: number | null;
  readonly updatedAt: string;
};

export function deriveLatestContextWindowSnapshot(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
): ContextWindowSnapshot | null {
  for (let index = activities.length - 1; index >= 0; index -= 1) {
    const activity = activities[index];
    if (!activity || activity.kind !== "context-window.updated") {
      continue;
    }

    const payload = asRecord(activity.payload);
    const usedTokens = asFiniteNumber(payload?.usedTokens);
    if (usedTokens === null || usedTokens < 0) {
      continue;
    }

    const maxTokens = asFiniteNumber(payload?.maxTokens);
    const usedPercentage =
      maxTokens !== null && maxTokens > 0 ? Math.min(100, (usedTokens / maxTokens) * 100) : null;
    const remainingTokens =
      maxTokens !== null ? Math.max(0, Math.round(maxTokens - usedTokens)) : null;
    const remainingPercentage = usedPercentage !== null ? Math.max(0, 100 - usedPercentage) : null;

    return {
      usedTokens,
      totalProcessedTokens: asFiniteNumber(payload?.totalProcessedTokens),
      maxTokens,
      remainingTokens,
      usedPercentage,
      remainingPercentage,
      inputTokens: asFiniteNumber(payload?.inputTokens),
      cachedInputTokens: asFiniteNumber(payload?.cachedInputTokens),
      outputTokens: asFiniteNumber(payload?.outputTokens),
      reasoningOutputTokens: asFiniteNumber(payload?.reasoningOutputTokens),
      lastUsedTokens: asFiniteNumber(payload?.lastUsedTokens),
      lastInputTokens: asFiniteNumber(payload?.lastInputTokens),
      lastCachedInputTokens: asFiniteNumber(payload?.lastCachedInputTokens),
      lastOutputTokens: asFiniteNumber(payload?.lastOutputTokens),
      lastReasoningOutputTokens: asFiniteNumber(payload?.lastReasoningOutputTokens),
      toolUses: asFiniteNumber(payload?.toolUses),
      durationMs: asFiniteNumber(payload?.durationMs),
      compactsAutomatically: asBoolean(payload?.compactsAutomatically) ?? false,
      autoCompactThreshold: asFiniteNumber(payload?.autoCompactThreshold),
      cacheWriteTokens: asFiniteNumber(payload?.cacheWriteTokens),
      lastCacheWriteTokens: asFiniteNumber(payload?.lastCacheWriteTokens),
      requestedModel: asNonEmptyString(payload?.requestedModel),
      servedModel: asNonEmptyString(payload?.servedModel),
      updatedAt: activity.createdAt,
    };
  }

  return null;
}

export function formatContextWindowTokens(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return "0";
  }
  if (value < 1_000) {
    return `${Math.round(value)}`;
  }
  if (value < 10_000) {
    return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  }
  if (value < 1_000_000) {
    return `${Math.round(value / 1_000)}k`;
  }
  return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}m`;
}

/**
 * Exowatt: prompt-cache hit rate of one request, as a 0–100 percentage.
 * The prompt is uncached input + cache reads + cache writes; the rate is the
 * share that came from cache. Null when the request reported no prompt tokens.
 */
export function computeCacheHitRate(input: {
  readonly inputTokens: number | null;
  readonly cachedInputTokens: number | null;
  readonly cacheWriteTokens: number | null;
}): number | null {
  const uncached = Math.max(0, input.inputTokens ?? 0);
  const cached = Math.max(0, input.cachedInputTokens ?? 0);
  const written = Math.max(0, input.cacheWriteTokens ?? 0);
  const prompt = uncached + cached + written;
  if (prompt <= 0 || input.cachedInputTokens === null) return null;
  return Math.max(0, Math.min(100, (cached / prompt) * 100));
}

/** Last-request cache hit rate from a snapshot, falling back to the session totals. */
export function deriveLastRequestCacheHitRate(usage: ContextWindowSnapshot): number | null {
  return (
    computeCacheHitRate({
      inputTokens: usage.lastInputTokens ?? null,
      cachedInputTokens: usage.lastCachedInputTokens ?? null,
      cacheWriteTokens: usage.lastCacheWriteTokens ?? null,
    }) ?? deriveSessionCacheHitRate(usage)
  );
}

/** Session-wide cache hit rate from a snapshot's cumulative totals. */
export function deriveSessionCacheHitRate(usage: ContextWindowSnapshot): number | null {
  return computeCacheHitRate({
    inputTokens: usage.inputTokens ?? null,
    cachedInputTokens: usage.cachedInputTokens ?? null,
    cacheWriteTokens: usage.cacheWriteTokens ?? null,
  });
}

/**
 * `provider/model` or a gateway alias → the short name people say: the part
 * after the last slash, with a vendor prefix such as `us.` or `claude-` kept
 * only when nothing else remains.
 */
export function formatServedModelName(model: string | null | undefined): string | null {
  if (!model) return null;
  const trimmed = model.trim();
  if (trimmed.length === 0) return null;
  const slash = trimmed.lastIndexOf("/");
  const id = slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
  return id.length > 0 ? id : trimmed;
}

/**
 * Same rule as the server's downgrade notice: aliases and dated ids of one
 * family match (`fable` vs `claude-fable-5-1`); a different family does not.
 */
export function servedModelMatchesRequested(
  requested: string | null | undefined,
  served: string | null | undefined,
): boolean {
  const a = formatServedModelName(requested)?.toLowerCase();
  const b = formatServedModelName(served)?.toLowerCase();
  if (!a || !b) return true;
  return a === b || a.includes(b) || b.includes(a);
}
