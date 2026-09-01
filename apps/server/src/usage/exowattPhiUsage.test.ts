import { describe, expect, it } from "@effect/vitest";

import { priceUsage } from "./usagePricing.ts";
import {
  initialExowattPhiScanState,
  makeExowattPhiRateTable,
  mapExowattPhiUsageEvent,
  parseExowattPhiTranscriptLine,
} from "./exowattPhiUsage.ts";

/** Captured from a real Phi 0.83 `--mode rpc` turn on 2026-09-01. */
const liveMessageEnd = {
  type: "message_end",
  message: {
    role: "assistant",
    provider: "exowatt",
    model: "fable",
    usage: {
      input: 590,
      output: 18,
      cacheRead: 20,
      cacheWrite: 4,
      reasoning: 7,
      totalTokens: 632,
      cost: {
        input: 0.0059,
        output: 0.0009,
        cacheRead: 0.00002,
        cacheWrite: 0.00005,
        total: 0.00687,
      },
    },
    stopReason: "stop",
    timestamp: 1_788_291_383_002,
  },
};

describe("Phi usage mapping", () => {
  it("maps live RPC usage, model, and Phi-reported cost", () => {
    const record = mapExowattPhiUsageEvent(liveMessageEnd, { sessionId: "phi-session" });

    expect(record).toEqual({
      provider: "phi",
      timestampMs: 1_788_291_383_002,
      model: "exowatt/fable",
      sessionId: "phi-session",
      totals: {
        uncachedInputTokens: 590,
        cachedInputTokens: 20,
        cacheCreationTokens: 4,
        outputTokens: 18,
        reasoningTokens: 7,
      },
      reportedCostUsd: 0.00687,
      dedupeKey: null,
    });
  });

  it("maps the persisted transcript copy with a stable dedupe key", () => {
    const state = initialExowattPhiScanState();
    parseExowattPhiTranscriptLine(
      JSON.stringify({
        type: "session",
        version: 3,
        id: "phi-session",
        timestamp: "2026-09-01T19:00:00.000Z",
        cwd: "/tmp/project",
      }),
      state,
    );
    const record = parseExowattPhiTranscriptLine(
      JSON.stringify({
        type: "message",
        id: "entry-1",
        parentId: null,
        timestamp: "2026-09-01T19:01:23.002Z",
        message: liveMessageEnd.message,
      }),
      state,
    );

    expect(record?.sessionId).toBe("phi-session");
    expect(record?.dedupeKey).toBe("phi-session:entry-1");
    expect(record?.model).toBe("exowatt/fable");
  });

  it("falls back to the fork-local model table when cost is absent", () => {
    const eventWithoutCost = {
      ...liveMessageEnd,
      message: {
        ...liveMessageEnd.message,
        usage: { ...liveMessageEnd.message.usage, cost: undefined },
      },
    };
    const record = mapExowattPhiUsageEvent(eventWithoutCost, { sessionId: "phi-session" });
    expect(record?.reportedCostUsd).toBeNull();

    const priced = priceUsage(
      makeExowattPhiRateTable(),
      record?.model ?? "",
      record?.totals ?? {
        uncachedInputTokens: 0,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
      },
      record?.reportedCostUsd ?? null,
    );
    expect(priced.costSource).toBe("modelPriced");
    expect(priced.costUsd).toBeCloseTo((590 * 10 + 20 * 1 + 4 * 12.5 + 18 * 50) / 1_000_000, 12);
  });

  it("overrides per-model fallback prices from settings JSON", () => {
    const rates = makeExowattPhiRateTable(
      JSON.stringify({
        "exowatt/fable": { input: 2, output: 4, cacheRead: 0.5, cacheWrite: 3 },
      }),
    );
    const priced = priceUsage(
      rates,
      "exowatt/fable",
      {
        uncachedInputTokens: 1_000_000,
        cachedInputTokens: 1_000_000,
        cacheCreationTokens: 1_000_000,
        outputTokens: 1_000_000,
        reasoningTokens: 0,
      },
      null,
    );

    expect(priced.costUsd).toBe(9.5);
  });
});
