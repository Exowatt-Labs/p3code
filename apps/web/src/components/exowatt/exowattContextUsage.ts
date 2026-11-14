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
 * Prompt-cache split of the latest request. Phi's message usage counts cache reads in
 * `inputTokens`, so context = input + output; its session-stats fallback breaks that identity
 * and is not one request's split, so it shows nothing.
 */
export function deriveExowattPromptCache(
  usage: Pick<
    ContextWindowSnapshotWithCost,
    "usedTokens" | "inputTokens" | "cachedInputTokens" | "outputTokens"
  >,
): ExowattPromptCacheFigures | null {
  const input = usage.inputTokens;
  const cached = usage.cachedInputTokens;
  if (input == null || cached == null || !(input > 0) || !(cached >= 0) || cached > input) {
    return null;
  }
  if (usage.usedTokens !== input + (usage.outputTokens ?? 0)) return null;
  const cachedTokens = cached;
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

/** Session and last-turn cost; sub-cent amounts keep four digits so they never read as $0.00. */
export function formatContextWindowCost(cost: {
  readonly amount: number;
  readonly currency: string;
}): string {
  const fractionDigits = Math.abs(cost.amount) > 0 && Math.abs(cost.amount) < 0.01 ? 4 : 2;
  const amount = cost.amount.toFixed(fractionDigits);
  return cost.currency === "USD" ? `$${amount}` : `${cost.currency} ${amount}`;
}
