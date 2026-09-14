import { describe, expect, it } from "vite-plus/test";
import * as DateTime from "effect/DateTime";
import { deriveLatestContextWindowSnapshot, formatContextWindowTokens } from "./contextWindow";

describe("V2 context window presentation", () => {
  it("uses retained compaction token data when available", () => {
    const snapshot = deriveLatestContextWindowSnapshot([
      {
        item: {
          id: "compaction-1" as never,
          threadId: "thread-1" as never,
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "completed",
          title: null,
          startedAt: null,
          completedAt: null,
          updatedAt: DateTime.makeUnsafe("2026-06-20T00:00:00.000Z"),
          type: "compaction",
          driver: null,
          beforeTokenCount: 10_000,
          afterTokenCount: 2_000,
        },
      },
    ]);
    expect(snapshot?.usedTokens).toBe(2_000);
    expect(snapshot?.totalProcessedTokens).toBe(10_000);
  });

  it("prefers current provider usage and preserves ACP cost", () => {
    const snapshot = deriveLatestContextWindowSnapshot([], undefined, {
      contextUsage: {
        usedTokens: 2_500,
        maxTokens: 10_000,
        cost: { amount: 0.42, currency: "USD" },
      },
      updatedAt: DateTime.makeUnsafe("2026-08-23T00:00:00.000Z"),
    });

    expect(snapshot).toMatchObject({
      usedTokens: 2_500,
      maxTokens: 10_000,
      remainingTokens: 7_500,
      usedPercentage: 25,
      cost: { amount: 0.42, currency: "USD" },
    });
  });

  it("formats compact token values", () => {
    expect(formatContextWindowTokens(1_500)).toBe("1.5k");
  });
});

describe("live provider-turn usage (#8144)", () => {
  it("prefers the provider's live report over compaction items", () => {
    const snapshot = deriveLatestContextWindowSnapshot([], {
      usedTokens: 42_000,
      maxTokens: 200_000,
      inputTokens: 40_000,
      outputTokens: 2_000,
      updatedAt: "2026-08-27T00:00:00.000Z",
    });
    expect(snapshot).not.toBeNull();
    expect(snapshot?.usedTokens).toBe(42_000);
    expect(snapshot?.maxTokens).toBe(200_000);
    expect(snapshot?.remainingTokens).toBe(158_000);
    expect(snapshot?.usedPercentage).toBe(21);
  });

  it("handles a report without a known context window", () => {
    const snapshot = deriveLatestContextWindowSnapshot([], {
      usedTokens: 42_000,
      updatedAt: "2026-08-27T00:00:00.000Z",
    });
    expect(snapshot?.maxTokens).toBeNull();
    expect(snapshot?.usedPercentage).toBeNull();
  });
});

describe("contextWindow cache and served model (exowatt)", () => {
  it("reads cache-write and model fields from the snapshot payload", () => {
    const snapshot = deriveLatestContextWindowSnapshot([
      makeActivity("activity-1", "context-window.updated", {
        usedTokens: 52_915,
        maxTokens: 200_000,
        lastInputTokens: 2,
        lastCachedInputTokens: 51_678,
        lastCacheWriteTokens: 1_086,
        inputTokens: 6,
        cachedInputTokens: 51_678,
        cacheWriteTokens: 52_764,
        requestedModel: "exowatt/fable",
        servedModel: "claude-fable-5-1",
      }),
    ]);
    expect(snapshot?.lastCacheWriteTokens).toBe(1_086);
    expect(snapshot?.cacheWriteTokens).toBe(52_764);
    expect(snapshot?.requestedModel).toBe("exowatt/fable");
    expect(snapshot?.servedModel).toBe("claude-fable-5-1");
    expect(Math.round(deriveLastRequestCacheHitRate(snapshot!) ?? -1)).toBe(98);
    expect(Math.round(deriveSessionCacheHitRate(snapshot!) ?? -1)).toBe(49);
  });

  it("leaves the new fields null when the payload omits them", () => {
    const snapshot = deriveLatestContextWindowSnapshot([
      makeActivity("activity-1", "context-window.updated", { usedTokens: 1_000 }),
    ]);
    expect(snapshot?.servedModel).toBeNull();
    expect(snapshot?.requestedModel).toBeNull();
    expect(snapshot?.lastCacheWriteTokens).toBeNull();
    expect(deriveLastRequestCacheHitRate(snapshot!)).toBeNull();
  });

  it("computes the cache hit rate as cached over the whole prompt", () => {
    expect(
      computeCacheHitRate({ inputTokens: 0, cachedInputTokens: 0, cacheWriteTokens: 51_678 }),
    ).toBe(0);
    expect(
      computeCacheHitRate({ inputTokens: 50, cachedInputTokens: 50, cacheWriteTokens: 0 }),
    ).toBe(50);
    expect(computeCacheHitRate({ inputTokens: 0, cachedInputTokens: 0, cacheWriteTokens: 0 })).toBe(
      null,
    );
    expect(
      computeCacheHitRate({ inputTokens: 10, cachedInputTokens: null, cacheWriteTokens: 0 }),
    ).toBe(null);
  });

  it("shortens served model ids and matches families like the server does", () => {
    expect(formatServedModelName("exowatt/fable")).toBe("fable");
    expect(formatServedModelName("claude-fable-5-1")).toBe("claude-fable-5-1");
    expect(formatServedModelName("  ")).toBeNull();
    expect(servedModelMatchesRequested("exowatt/fable", "claude-fable-5-1")).toBe(true);
    expect(servedModelMatchesRequested("exowatt/fable", "opus")).toBe(false);
    expect(servedModelMatchesRequested(null, "opus")).toBe(true);
  });
});
