import { assert, describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import {
  awaitPhiRpcResponse,
  PHI_PROMPT_ACK_TIMEOUT_MS,
  parsePhiCliVersion,
  parsePhiModelSlug,
  phiRecordNumber,
  phiRecordString,
  phiRpcRequestTimeoutMs,
  splitPhiJsonlChunks,
} from "./PhiRpc.ts";

describe("PhiRpc", () => {
  it("exowatt: keeps the Forca prerelease tag when parsing phi --version", () => {
    expect(parsePhiCliVersion("0.83.0-exo.26\n")).toBe("0.83.0-exo.26");
    expect(parsePhiCliVersion("phi 0.83.0")).toBe("0.83.0");
    expect(parsePhiCliVersion("nope")).toBeNull();
  });

  it("parses provider-qualified Phi model slugs", () => {
    expect(parsePhiModelSlug("anthropic/claude-sonnet")).toEqual({
      provider: "anthropic",
      modelId: "claude-sonnet",
    });
    expect(parsePhiModelSlug("missing-provider")).toBeNull();
    expect(parsePhiModelSlug("/missing-provider")).toBeNull();
    expect(parsePhiModelSlug("missing-model/")).toBeNull();
  });

  it("reads typed fields without coercion", () => {
    expect(phiRecordString({ value: "phi" }, "value")).toBe("phi");
    expect(phiRecordString({ value: 83 }, "value")).toBeUndefined();
    expect(phiRecordNumber({ value: 0.83 }, "value")).toBe(0.83);
    expect(phiRecordNumber({ value: Number.NaN }, "value")).toBeUndefined();
  });

  it("frames LF-delimited JSON while preserving partial records", () => {
    expect(splitPhiJsonlChunks("", '{"type":"one"}\r\n{"type":"tw')).toEqual([
      ['{"type":"one"}'],
      '{"type":"tw',
    ]);
    expect(splitPhiJsonlChunks('{"type":"tw', 'o"}\n\n')).toEqual([['{"type":"two"}'], ""]);
  });

  it.effect("keeps prompt acknowledgements pending past 30 seconds", () =>
    Effect.gen(function* () {
      const response = yield* Deferred.make<unknown, never>();
      const transportDown = yield* Deferred.make<never, never>();
      const request = yield* awaitPhiRpcResponse(
        Deferred.await(response),
        Deferred.await(transportDown),
        { type: "prompt" },
      ).pipe(Effect.forkChild);

      yield* TestClock.adjust("31 seconds");
      expect(request.pollUnsafe()).toBeUndefined();

      yield* TestClock.adjust(PHI_PROMPT_ACK_TIMEOUT_MS - 31_000 + 1);
      const result = yield* Effect.exit(Fiber.join(request));
      assert(Exit.isFailure(result));
      expect(result.cause.toString()).toContain(`timed out after ${PHI_PROMPT_ACK_TIMEOUT_MS}ms`);
      expect(phiRpcRequestTimeoutMs({ type: "get_state" })).toBe(30_000);
    }),
  );
});
