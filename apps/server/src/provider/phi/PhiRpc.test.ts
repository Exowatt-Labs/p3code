import { assert, describe, it } from "@effect/vitest";

import { isRecommendedPhiVersion, isSupportedPhiVersion, parsePhiCliVersion } from "./PhiRpc.ts";

describe("Phi version policy", () => {
  it("keeps the Exowatt prerelease when parsing `phi --version`", () => {
    assert.equal(parsePhiCliVersion("phi 0.83.0-exo.56\n"), "0.83.0-exo.56");
    assert.equal(parsePhiCliVersion("0.83.0"), "0.83.0");
  });

  it("accepts every Exowatt build of the floor release", () => {
    // Plain semver ranks 0.83.0-exo.N below 0.83.0; the floor must not.
    assert.isTrue(isSupportedPhiVersion("0.83.0-exo.1"));
    assert.isTrue(isSupportedPhiVersion("0.83.0-exo.56"));
    assert.isFalse(isSupportedPhiVersion("0.82.9-exo.99"));
  });

  it("recommends the first build with session-scoped set_model", () => {
    assert.isFalse(isRecommendedPhiVersion("0.83.0-exo.34"));
    assert.isTrue(isRecommendedPhiVersion("0.83.0-exo.35"));
    assert.isTrue(isRecommendedPhiVersion("0.84.0"));
  });
});
