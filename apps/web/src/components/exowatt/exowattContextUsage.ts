import type { ContextWindowSnapshotWithCost } from "~/lib/contextWindow";

/**
 * exowatt-context-usage-guard: the usage section P3 adds under upstream's context-window
 * hover. The orchestration-v2 port dropped its prompt-cache figures once,
 * and its cost line hid itself for unpriced models, which read as "the feature is gone".
 * See docs/internals/exowatt-delta.md before removing it.
 */
export interface ExowattPromptCacheFigures {
  /** Share of the latest request's input that was read from the prompt cache, 0–100. */
  readonly hitRate: number;
  readonly cachedTokens: number;
  readonly uncachedTokens: number;
  readonly outputTokens: number | null;
}

/**
 * Prompt-cache split of the latest reported request. Phi's `inputTokens` already includes the
 * cache read, so the uncached share is the difference. Null when the provider reports no split.
 */
export function deriveExowattPromptCache(
  usage: Pick<ContextWindowSnapshotWithCost, "inputTokens" | "cachedInputTokens" | "outputTokens">,
): ExowattPromptCacheFigures | null {
  const input = usage.inputTokens;
  const cached = usage.cachedInputTokens;
  if (input == null || cached == null || !(input > 0) || !(cached >= 0)) return null;
  const cachedTokens = Math.min(cached, input);
  return {
    hitRate: (cachedTokens / input) * 100,
    cachedTokens,
    uncachedTokens: input - cachedTokens,
    outputTokens: usage.outputTokens ?? null,
  };
}

export function formatExowattCacheHitRate(value: number): string {
  if (value >= 99.5) return "100%";
  if (value < 10) return `${value.toFixed(1).replace(/\.0$/, "")}%`;
  return `${Math.round(value)}%`;
}
