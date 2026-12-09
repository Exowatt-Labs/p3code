import { assert, describe, it } from "@effect/vitest";

import {
  buildRouterTelemetryProperties,
  isRouterTelemetryTrainingEligible,
  safeTelemetryModel,
  summarizeRouterTelemetry,
} from "./DelegatedTaskAnalytics.ts";

describe("DelegatedTaskAnalytics", () => {
  it("normalizes Phi effort-suffixed model labels while keeping custom aliases excluded", () => {
    assert.equal(safeTelemetryModel([], "exowatt/qwen4:high"), "exowatt/qwen4");
    assert.equal(safeTelemetryModel([], "qwen4:high"), "qwen4");
    assert.equal(safeTelemetryModel([], "qwen4 high"), "qwen4");
    assert.equal(safeTelemetryModel([], "claude-opus-5-5:high"), "claude-opus-5-5");
    // Catalog lookup matches canonical Anthropic model name without the gateway prefix.
    assert.equal(
      safeTelemetryModel([], "exowatt-1m/claude-sonnet-5-5:medium"),
      "claude-sonnet-5-5",
    );
    assert.equal(safeTelemetryModel([], "exowatt/gemini-4-neon:high"), "exowatt/gemini-4-neon");
    // Custom private/local model aliases must NEVER leak into telemetry.
    assert.isUndefined(safeTelemetryModel([], "my-secret-customer-finetune:high"));
    assert.isUndefined(safeTelemetryModel([], "ollama/private-model"));
    assert.isUndefined(safeTelemetryModel([], ""));
    assert.isUndefined(safeTelemetryModel([], null));
  });

  it("marks unattributed ambiguous rows non-training-eligible and computes unattributed share in telemetry summary", () => {
    const attributed = buildRouterTelemetryProperties(
      {
        source: "system1",
        tier: "cheap",
        path: "single",
        attribution: "attributed",
        latencyMs: 170,
        confidence: 0.91,
      },
      "claude-opus-5-5",
    );
    assert.equal(attributed.routerAttribution, "attributed");
    assert.isTrue(attributed.routerTrainingEligible);
    assert.isUndefined(attributed.routerUnattributedReason);
    assert.isTrue(
      isRouterTelemetryTrainingEligible(attributed as unknown as Record<string, unknown>),
    );

    const dupSibling = buildRouterTelemetryProperties(
      {
        source: "system1",
        tier: "cheap",
        path: "single",
        attribution: "unattributed",
        unattributedReason: "duplicate_task_model_sibling",
        latencyMs: 165,
        confidence: 0.9,
      },
      "claude-opus-5-5",
    );
    assert.equal(dupSibling.routerAttribution, "unattributed");
    assert.isFalse(dupSibling.routerTrainingEligible);
    assert.equal(dupSibling.routerUnattributedReason, "duplicate_task_model_sibling");
    assert.isFalse(
      isRouterTelemetryTrainingEligible(dupSibling as unknown as Record<string, unknown>),
    );

    const chainPrev = buildRouterTelemetryProperties(
      {
        source: "system1",
        tier: "cheap",
        path: "single",
        attribution: "unattributed",
        unattributedReason: "chain_previous_placeholder",
        latencyMs: 168,
        confidence: 0.89,
      },
      "claude-opus-5-5",
    );
    assert.equal(chainPrev.routerAttribution, "unattributed");
    assert.isFalse(chainPrev.routerTrainingEligible);
    assert.equal(chainPrev.routerUnattributedReason, "chain_previous_placeholder");
    assert.isFalse(
      isRouterTelemetryTrainingEligible(chainPrev as unknown as Record<string, unknown>),
    );

    const summary = summarizeRouterTelemetry([
      attributed as unknown as Record<string, unknown>,
      attributed as unknown as Record<string, unknown>,
      dupSibling as unknown as Record<string, unknown>,
      chainPrev as unknown as Record<string, unknown>,
      // Non-routed event should be ignored by router telemetry summary.
      { status: "completed", origin: "app_owned" },
    ]);
    assert.deepEqual(summary, {
      totalRouted: 4,
      attributedCount: 2,
      unattributedCount: 2,
      unattributedShare: 0.5,
      trainingEligibleCount: 2,
      unattributedByReason: {
        duplicate_task_model_sibling: 1,
        chain_previous_placeholder: 1,
      },
    });
  });
});
