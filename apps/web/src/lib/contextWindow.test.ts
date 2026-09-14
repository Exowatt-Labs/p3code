import { describe, expect, it } from "vite-plus/test";
import { EventId, type OrchestrationThreadActivity, TurnId } from "@t3tools/contracts";

import {
  computeCacheHitRate,
  deriveLastRequestCacheHitRate,
  deriveLatestContextWindowSnapshot,
  deriveSessionCacheHitRate,
  formatContextWindowTokens,
  formatServedModelName,
  servedModelMatchesRequested,
} from "./contextWindow";

function makeActivity(id: string, kind: string, payload: unknown): OrchestrationThreadActivity {
  return {
    id: EventId.make(id),
    tone: "info",
    kind,
    summary: kind,
    payload,
    turnId: TurnId.make("turn-1"),
    createdAt: "2026-03-23T00:00:00.000Z",
  };
}

describe("contextWindow", () => {
  it("derives the latest valid context window snapshot", () => {
    const snapshot = deriveLatestContextWindowSnapshot([
      makeActivity("activity-1", "context-window.updated", {
        usedTokens: 1000,
      }),
      makeActivity("activity-2", "tool.started", {}),
      makeActivity("activity-3", "context-window.updated", {
        usedTokens: 14_000,
        maxTokens: 258_000,
        compactsAutomatically: true,
        autoCompactThreshold: 200_000,
      }),
    ]);

    expect(snapshot).not.toBeNull();
    expect(snapshot?.usedTokens).toBe(14_000);
    expect(snapshot?.totalProcessedTokens).toBeNull();
    expect(snapshot?.maxTokens).toBe(258_000);
    expect(snapshot?.compactsAutomatically).toBe(true);
    expect(snapshot?.autoCompactThreshold).toBe(200_000);
  });

  it("ignores malformed payloads", () => {
    const snapshot = deriveLatestContextWindowSnapshot([
      makeActivity("activity-1", "context-window.updated", {}),
    ]);

    expect(snapshot).toBeNull();
  });

  it("keeps valid zero-usage snapshots", () => {
    const snapshot = deriveLatestContextWindowSnapshot([
      makeActivity("activity-1", "context-window.updated", {
        usedTokens: 0,
        maxTokens: 100_000,
      }),
    ]);

    expect(snapshot).toMatchObject({
      usedTokens: 0,
      maxTokens: 100_000,
      remainingTokens: 100_000,
      usedPercentage: 0,
      remainingPercentage: 100,
    });
  });

  it("formats compact token counts", () => {
    expect(formatContextWindowTokens(999)).toBe("999");
    expect(formatContextWindowTokens(1400)).toBe("1.4k");
    expect(formatContextWindowTokens(14_000)).toBe("14k");
    expect(formatContextWindowTokens(258_000)).toBe("258k");
  });

  it("includes total processed tokens when available", () => {
    const snapshot = deriveLatestContextWindowSnapshot([
      makeActivity("activity-1", "context-window.updated", {
        usedTokens: 81_659,
        totalProcessedTokens: 748_126,
        maxTokens: 258_400,
        lastUsedTokens: 81_659,
      }),
    ]);

    expect(snapshot?.usedTokens).toBe(81_659);
    expect(snapshot?.totalProcessedTokens).toBe(748_126);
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
