import { describe, expect, it } from "vite-plus/test";
import { deriveExowattPromptCache, formatExowattCacheHitRate } from "./exowattContextUsage";

describe("deriveExowattPromptCache", () => {
  it("splits the latest request's input into cached and uncached tokens", () => {
    const figures = deriveExowattPromptCache({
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
      deriveExowattPromptCache({ inputTokens: 1_000, cachedInputTokens: null, outputTokens: 5 }),
    ).toBeNull();
    expect(
      deriveExowattPromptCache({ inputTokens: 0, cachedInputTokens: 0, outputTokens: null }),
    ).toBeNull();
  });

  it("never reports more cached than total input", () => {
    const figures = deriveExowattPromptCache({
      inputTokens: 100,
      cachedInputTokens: 120,
      outputTokens: null,
    });
    expect(figures?.uncachedTokens).toBe(0);
    expect(formatExowattCacheHitRate(figures!.hitRate)).toBe("100%");
  });

  it("formats small hit rates with one decimal", () => {
    expect(formatExowattCacheHitRate(4.25)).toBe("4.3%");
    expect(formatExowattCacheHitRate(0)).toBe("0%");
  });
});
