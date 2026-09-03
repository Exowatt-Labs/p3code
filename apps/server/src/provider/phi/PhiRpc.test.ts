import { describe, expect, it } from "vite-plus/test";

import {
  parsePhiCliVersion,
  parsePhiModelSlug,
  phiRecordNumber,
  phiRecordString,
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
});
