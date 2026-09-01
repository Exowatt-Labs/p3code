import { describe, expect, it } from "vite-plus/test";

import { formatExowattVersionLabel } from "./ExowattVersionLabel";

describe("formatExowattVersionLabel", () => {
  it("formats the upstream base and compact P3 release suffix", () => {
    expect(formatExowattVersionLabel("0.0.37-exowatt.12", false)).toEqual({
      compactLabel: "T3 0.0.37 · P3 exowatt.12",
      t3VersionLabel: "t3code v0.0.37",
      p3VersionLabel: "P3 Code v0.0.37-exowatt.12",
      copyText: "t3code v0.0.37\nP3 Code v0.0.37-exowatt.12",
    });
  });

  it("marks the P3 build as dev while preserving the local upstream base", () => {
    expect(formatExowattVersionLabel("0.0.37", true)).toEqual({
      compactLabel: "T3 0.0.37 · P3 dev",
      t3VersionLabel: "t3code v0.0.37",
      p3VersionLabel: "P3 Code dev",
      copyText: "t3code v0.0.37\nP3 Code dev",
    });
  });
});
