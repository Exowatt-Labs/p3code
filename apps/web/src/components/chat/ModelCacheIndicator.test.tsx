import { EventId, TurnId } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { deriveLatestContextWindowSnapshot } from "~/lib/contextWindow";
import {
  ModelCacheIndicator,
  formatCacheHitRate,
  resolveModelCacheIndicatorModel,
  shouldShowModelCacheIndicator,
} from "./ModelCacheIndicator";

vi.mock("../ui/popover", () => ({
  Popover: ({ children }: { children: ReactNode }) => children,
  PopoverPopup: ({ children }: { children: ReactNode }) => children,
  PopoverTrigger: ({ render }: { render: ReactNode }) => <div>{render}</div>,
}));

function snapshot(payload: Record<string, unknown>) {
  const usage = deriveLatestContextWindowSnapshot([
    {
      id: EventId.make("activity-1"),
      tone: "info",
      kind: "context-window.updated",
      summary: "Context updated",
      payload,
      turnId: TurnId.make("turn-1"),
      createdAt: "2026-09-14T12:00:00.000Z",
    },
  ]);
  if (!usage) throw new Error("fixture did not produce a snapshot");
  return usage;
}

const phiUsage = snapshot({
  usedTokens: 52_915,
  maxTokens: 200_000,
  lastInputTokens: 2,
  lastCachedInputTokens: 51_678,
  lastCacheWriteTokens: 1_086,
  lastOutputTokens: 149,
  inputTokens: 6,
  cachedInputTokens: 51_678,
  cacheWriteTokens: 52_764,
  requestedModel: "exowatt/fable",
  servedModel: "claude-fable-5-1",
});

describe("ModelCacheIndicator", () => {
  it("shows the served model and the last request's cache hit rate", () => {
    const markup = renderToStaticMarkup(
      <ModelCacheIndicator usage={phiUsage} requestedModelDisplayName="Fable" />,
    );
    expect(markup).toContain("claude-fable-5-1");
    expect(markup).toContain("98%");
    expect(markup).toContain("cached");
    expect(markup).not.toContain('data-model-mismatch="true"');
    // Popover body names the concrete requested id, not the picker label.
    expect(markup).toContain("Requested");
    expect(markup).toContain("fable");
    expect(markup).toContain("Session average");
  });

  it("flags a served model from a different family", () => {
    const usage = snapshot({
      usedTokens: 10_000,
      lastInputTokens: 100,
      lastCachedInputTokens: 9_900,
      lastCacheWriteTokens: 0,
      requestedModel: "exowatt/fable",
      servedModel: "opus",
    });
    const markup = renderToStaticMarkup(
      <ModelCacheIndicator usage={usage} requestedModelDisplayName="Fable" />,
    );
    expect(markup).toContain('data-model-mismatch="true"');
    expect(markup).toContain("served a different model");
    expect(resolveModelCacheIndicatorModel({ usage, requestedModelDisplayName: "Fable" })).toEqual({
      label: "opus",
      served: "opus",
      requested: "fable",
      mismatch: true,
    });
  });

  it("falls back to the selected model name when the gateway did not say", () => {
    const usage = snapshot({
      usedTokens: 10_000,
      lastInputTokens: 5_000,
      lastCachedInputTokens: 5_000,
    });
    const markup = renderToStaticMarkup(
      <ModelCacheIndicator usage={usage} requestedModelDisplayName="Fable" />,
    );
    expect(markup).toContain("Fable");
    expect(markup).toContain("50%");
    expect(markup).toContain("has not said which model");
  });

  it("renders nothing for a snapshot without a served model or cache figures", () => {
    const usage = snapshot({ usedTokens: 100_000, maxTokens: 1_000_000, inputTokens: 90_000 });
    expect(renderToStaticMarkup(<ModelCacheIndicator usage={usage} />)).toBe("");
  });

  it("formats rates for the chip", () => {
    expect(formatCacheHitRate(null)).toBeNull();
    expect(formatCacheHitRate(0)).toBe("0%");
    expect(formatCacheHitRate(4.26)).toBe("4.3%");
    expect(formatCacheHitRate(97.9)).toBe("98%");
    expect(formatCacheHitRate(99.7)).toBe("100%");
  });
});

describe("shouldShowModelCacheIndicator", () => {
  it("is true with a served model or a cache split, false otherwise", () => {
    expect(shouldShowModelCacheIndicator(null)).toBe(false);
    expect(shouldShowModelCacheIndicator(phiUsage)).toBe(true);
    expect(
      shouldShowModelCacheIndicator(
        snapshot({ usedTokens: 10, lastInputTokens: 4, lastCachedInputTokens: 0 }),
      ),
    ).toBe(true);
    expect(
      shouldShowModelCacheIndicator(snapshot({ usedTokens: 100_000, maxTokens: 1_000_000 })),
    ).toBe(false);
  });
});
