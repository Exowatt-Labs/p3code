import { describe, expect, it } from "vite-plus/test";
import {
  deriveExowattPromptCache,
  formatContextWindowCost,
  formatExowattCacheHitRate,
} from "./exowattContextUsage";

describe("deriveExowattPromptCache", () => {
  it("splits the latest request's input into cached and uncached tokens", () => {
    const figures = deriveExowattPromptCache({
      usedTokens: 346_790,
      inputTokens: 346_097,
      cachedInputTokens: 344_081,
      outputTokens: 693,
    });
    expect(figures?.cachedTokens).toBe(344_081);
    expect(figures?.uncachedTokens).toBe(2_016);
    expect(figures?.outputTokens).toBe(693);
    expect(formatExowattCacheHitRate(figures!.hitRate)).toBe("99%");
  });

  it("shows nothing when the provider reports no cache split", () => {
    expect(
      deriveExowattPromptCache({
        usedTokens: 1_005,
        inputTokens: 1_000,
        cachedInputTokens: null,
        outputTokens: 5,
      }),
    ).toBeNull();
    expect(
      deriveExowattPromptCache({
        usedTokens: 0,
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: null,
      }),
    ).toBeNull();
  });

  it("ignores Phi's session-stats fallback, whose input excludes cache reads", () => {
    expect(
      deriveExowattPromptCache({
        usedTokens: 150_000,
        inputTokens: 31_379,
        cachedInputTokens: 116_950,
        outputTokens: 1_671,
      }),
    ).toBeNull();
    expect(
      deriveExowattPromptCache({
        usedTokens: 150_000,
        inputTokens: 90_000,
        cachedInputTokens: 40_000,
        outputTokens: 2_000,
      }),
    ).toBeNull();
  });

  it("formats small hit rates with one decimal", () => {
    expect(formatExowattCacheHitRate(4.25)).toBe("4.3%");
    expect(formatExowattCacheHitRate(0)).toBe("0%");
    expect(formatExowattCacheHitRate(99.7)).toBe("100%");
  });
});

describe("formatContextWindowCost", () => {
  it("keeps ordinary and sub-cent costs readable", () => {
    expect(formatContextWindowCost({ amount: 0.42, currency: "USD" })).toBe("$0.42");
    expect(formatContextWindowCost({ amount: 0.0042, currency: "USD" })).toBe("$0.0042");
    expect(formatContextWindowCost({ amount: 1.5, currency: "EUR" })).toBe("EUR 1.50");
  });
});
