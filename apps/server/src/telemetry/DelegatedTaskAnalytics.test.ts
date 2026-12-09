import { assert, describe, it } from "@effect/vitest";

import { safeTelemetryModel } from "./DelegatedTaskAnalytics.ts";

describe("DelegatedTaskAnalytics.safeTelemetryModel", () => {
  it("normalizes Phi effort-suffixed model labels while keeping custom aliases excluded", () => {
    assert.equal(safeTelemetryModel([], "exowatt/qwen4:high"), "exowatt/qwen4");
    assert.equal(safeTelemetryModel([], "qwen4:high"), "qwen4");
    assert.equal(safeTelemetryModel([], "qwen4 high"), "qwen4");
    assert.equal(safeTelemetryModel([], "claude-opus-5-5:high"), "claude-opus-5-5");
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
});
