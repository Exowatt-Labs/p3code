/**
 * Phi usage mapping and fallback prices.
 *
 * Phi 0.83 emits an assistant-message `usage` object on `message_end` RPC
 * events and persists the same object in its JSONL session transcript. Token
 * fields are disjoint and `usage.cost.total` is Phi's own API-equivalent USD
 * calculation. The table below is used only when an older/custom provider
 * omits that cost.
 *
 * @module exowattPhiUsage
 */
import type { UsageTokenTotals } from "@t3tools/contracts";

import type { ModelRate, RateTable } from "./usagePricing.ts";
import { totalTokens, type UsageRecord } from "./usageTranscripts.ts";

export interface ExowattPhiScanState {
  sessionId: string;
}

export function initialExowattPhiScanState(): ExowattPhiScanState {
  return { sessionId: "" };
}

export interface ExowattPhiPricePerMillion {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
}

/**
 * Phi 0.83's built-in Exowatt catalog, in USD per million tokens.
 *
 * Kept fork-local so an upstream refresh cannot silently discard P3's fallback
 * pricing. Phi-reported cost always wins over this table.
 */
export const EXOWATT_PHI_DEFAULT_PRICES_PER_MILLION = {
  "exowatt/fable": { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 },
  "exowatt/opus": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "exowatt/claude-opus-5": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "exowatt/sonnet": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  "exowatt/haiku": { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
  "exowatt/gpt-oss": { input: 0.15, output: 0.6, cacheRead: 0, cacheWrite: 0 },
  "exowatt/deepseek": { input: 0.62, output: 1.85, cacheRead: 0, cacheWrite: 0 },
  "exowatt/glm": { input: 1, output: 3.2, cacheRead: 0, cacheWrite: 0 },
  "exowatt/minimax": { input: 0.3, output: 1.2, cacheRead: 0, cacheWrite: 0 },
  "exowatt/kimi": { input: 0.6, output: 3.03, cacheRead: 0, cacheWrite: 0 },
  "exowatt/qwen-coder": { input: 0.5, output: 1.2, cacheRead: 0, cacheWrite: 0 },
  "exowatt/llama": { input: 0.24, output: 0.97, cacheRead: 0, cacheWrite: 0 },
  "exowatt/luna": { input: 0.1, output: 0.6, cacheRead: 0.01, cacheWrite: 0 },
  "exowatt/terra": { input: 2, output: 12, cacheRead: 0.2, cacheWrite: 0 },
  "exowatt/sol": { input: 5, output: 30, cacheRead: 0.5, cacheWrite: 0 },
  "exowatt-1m/fable": { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 },
  "exowatt-1m/opus": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
} as const satisfies Readonly<Record<string, ExowattPhiPricePerMillion>>;

function finiteNonNegative(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function positiveInt(value: unknown): number {
  const number = finiteNonNegative(value);
  return number === null ? 0 : Math.trunc(number);
}

function toRate(price: ExowattPhiPricePerMillion): ModelRate {
  return {
    inputCostPerToken: price.input / 1_000_000,
    outputCostPerToken: price.output / 1_000_000,
    cacheReadCostPerToken: price.cacheRead / 1_000_000,
    cacheCreationCostPerToken: price.cacheWrite / 1_000_000,
  };
}

function parsePrice(value: unknown): ExowattPhiPricePerMillion | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const input = finiteNonNegative(record["input"]);
  const output = finiteNonNegative(record["output"]);
  const cacheRead = finiteNonNegative(record["cacheRead"]);
  const cacheWrite = finiteNonNegative(record["cacheWrite"]);
  if (input === null || output === null || cacheRead === null || cacheWrite === null) return null;
  return { input, output, cacheRead, cacheWrite };
}

/** Builds fallback rates, overlaying valid settings JSON entries by model slug. */
export function makeExowattPhiRateTable(overridesJson = ""): RateTable {
  const prices = new Map<string, ExowattPhiPricePerMillion>(
    Object.entries(EXOWATT_PHI_DEFAULT_PRICES_PER_MILLION),
  );

  if (overridesJson.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(overridesJson);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        for (const [model, value] of Object.entries(parsed as Record<string, unknown>)) {
          const price = parsePrice(value);
          const normalizedModel = model.trim().toLowerCase();
          if (price !== null && normalizedModel.length > 0) prices.set(normalizedModel, price);
        }
      }
    } catch {
      // Invalid override text leaves the well-known defaults intact.
    }
  }

  return new Map([...prices].map(([model, price]) => [model, toRate(price)]));
}

/** Merges Phi fallbacks into the shared model-rate store; settings win last. */
export function addExowattPhiRates(base: RateTable, overridesJson = ""): RateTable {
  return new Map([...base, ...makeExowattPhiRateTable(overridesJson)]);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseTimestampMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Maps the live `message_end` event shape into the shared usage record.
 *
 * `sessionId` comes from RPC `get_state`; `dedupeKey` is optional for live
 * events and is supplied from the persisted entry id during transcript scans.
 */
export function mapExowattPhiUsageEvent(
  event: unknown,
  context: {
    readonly sessionId: string;
    readonly dedupeKey?: string | null;
    readonly timestampMs?: number;
  },
): UsageRecord | null {
  const eventRecord = asRecord(event);
  if (eventRecord?.["type"] !== "message_end") return null;
  const message = asRecord(eventRecord["message"]);
  if (message?.["role"] !== "assistant") return null;
  const usage = asRecord(message["usage"]);
  if (usage === null) return null;

  const provider = typeof message["provider"] === "string" ? message["provider"] : "";
  const modelId = typeof message["model"] === "string" ? message["model"] : "";
  if (provider.length === 0 || modelId.length === 0) return null;

  const outputTokens = positiveInt(usage["output"]);
  const totals: UsageTokenTotals = {
    uncachedInputTokens: positiveInt(usage["input"]),
    cachedInputTokens: positiveInt(usage["cacheRead"]),
    cacheCreationTokens: positiveInt(usage["cacheWrite"]),
    outputTokens,
    reasoningTokens: Math.min(outputTokens, positiveInt(usage["reasoning"])),
  };
  if (totalTokens(totals) === 0) return null;

  const timestampMs = context.timestampMs ?? parseTimestampMs(message["timestamp"]);
  if (timestampMs === null) return null;
  const cost = asRecord(usage["cost"]);
  const reportedCostUsd = finiteNonNegative(cost?.["total"]);

  return {
    provider: "phi",
    timestampMs,
    model: `${provider}/${modelId}`,
    sessionId: context.sessionId,
    totals,
    reportedCostUsd,
    dedupeKey: context.dedupeKey ?? null,
  };
}

/** Parses a persisted Phi JSONL entry and maintains its session id. */
export function parseExowattPhiTranscriptLine(
  line: string,
  state: ExowattPhiScanState,
): UsageRecord | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  const entry = asRecord(parsed);
  if (entry === null) return null;

  if (entry["type"] === "session") {
    if (typeof entry["id"] === "string") state.sessionId = entry["id"];
    return null;
  }
  if (entry["type"] !== "message") return null;

  const entryId = typeof entry["id"] === "string" ? entry["id"] : null;
  const timestampMs = parseTimestampMs(entry["timestamp"]);
  return mapExowattPhiUsageEvent(
    { type: "message_end", message: entry["message"] },
    {
      sessionId: state.sessionId,
      dedupeKey: entryId === null ? null : `${state.sessionId}:${entryId}`,
      ...(timestampMs === null ? {} : { timestampMs }),
    },
  );
}
