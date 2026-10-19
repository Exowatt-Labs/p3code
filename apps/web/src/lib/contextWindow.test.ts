import { describe, expect, it } from "vite-plus/test";
import * as DateTime from "effect/DateTime";
import {
  deriveLatestContextWindowSnapshot,
  formatContextWindowTokens,
  latestProviderTurnTokenUsage,
  withProviderTurnCost,
} from "./contextWindow";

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

  it.each([
    [999_499, "999k"],
    [999_500, "1m"],
    [999_999, "1m"],
    [1_000_000, "1m"],
    [1_100_000, "1.1m"],
  ])("formats %d tokens as %s at the million boundary", (tokens, expected) => {
    expect(formatContextWindowTokens(tokens)).toBe(expected);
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

describe("latestProviderTurnTokenUsage", () => {
  it("picks the newest report, not the last turn in snapshot order", () => {
    const usage = (usedTokens: number, updatedAt: string) => ({
      tokenUsage: { usedTokens, updatedAt },
    });
    const latest = latestProviderTurnTokenUsage([
      usage(300_000, "2026-06-20T12:00:00.000Z"),
      {},
      usage(90_000, "2026-06-20T09:00:00.000Z"),
    ]);
    expect(latest?.usedTokens).toBe(300_000);
  });
});

describe("withProviderTurnCost", () => {
  const live = deriveLatestContextWindowSnapshot([], {
    usedTokens: 1_000,
    updatedAt: "2026-10-07T00:03:00.000Z",
  });
  const turn = (providerThreadId: string, ordinal: number, costUsd?: number, minute = ordinal) => ({
    providerThreadId: providerThreadId as never,
    ordinal,
    tokenUsage: {
      usedTokens: 1_000,
      ...(costUsd === undefined ? {} : { costUsd }),
      updatedAt: `2026-10-07T00:0${minute}:00.000Z`,
    },
  });

  it("shows the latest session cost and the last turn's share of it", () => {
    // Turn 3 is still running: its live report has no cost yet.
    const snapshot = withProviderTurnCost(live, [
      turn("pt-1", 1, 0.5),
      turn("pt-1", 2, 1.84),
      turn("pt-1", 3),
    ]);
    expect(snapshot?.cost).toEqual({ amount: 1.84, currency: "USD" });
    expect(snapshot?.lastTurnCost?.amount).toBeCloseTo(1.34);
    expect(snapshot?.usedTokens).toBe(1_000);
  });

  it("prices the first turn whole and skips the last turn when its predecessor is unknown", () => {
    expect(withProviderTurnCost(live, [turn("pt-1", 1, 0.2)])?.lastTurnCost).toEqual({
      amount: 0.2,
      currency: "USD",
    });
    const windowed = withProviderTurnCost(live, [turn("pt-1", 5, 3)]);
    expect(windowed?.cost?.amount).toBe(3);
    expect(windowed?.lastTurnCost).toBeNull();
  });

  it("leaves the snapshot alone when no turn reported a priced cost", () => {
    expect(withProviderTurnCost(live, [turn("pt-1", 1)])).toBe(live);
    expect(withProviderTurnCost(live, [turn("pt-1", 1, 0)])).toBe(live);
    expect(withProviderTurnCost(null, [turn("pt-1", 1, 1)])).toBeNull();
  });
});
