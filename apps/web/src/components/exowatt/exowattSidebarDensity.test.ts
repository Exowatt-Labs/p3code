import { describe, expect, it } from "vite-plus/test";

import {
  resolveExowattSidebarRowProjectPrefix,
  resolveExowattSidebarRowVariant,
} from "./exowattSidebarDensity";

describe("resolveExowattSidebarRowVariant", () => {
  it("keeps upstream's mapping in comfortable density", () => {
    expect(resolveExowattSidebarRowVariant("pinned", "comfortable")).toBe("card");
    expect(resolveExowattSidebarRowVariant("active", "comfortable")).toBe("card");
    expect(resolveExowattSidebarRowVariant("snoozed", "comfortable")).toBe("slim");
    expect(resolveExowattSidebarRowVariant("settled", "comfortable")).toBe("slim");
  });

  it("collapses every row to the slim single line in compact density", () => {
    for (const section of ["pinned", "active", "snoozed", "settled"] as const) {
      expect(resolveExowattSidebarRowVariant(section, "compact")).toBe("slim");
    }
  });
});

describe("resolveExowattSidebarRowProjectPrefix", () => {
  const base = {
    density: "compact" as const,
    groupByProject: false,
    scopedToOneProject: false,
    projectTitle: "Exowatt",
  };

  it("labels compact rows with their project in a mixed flat stream", () => {
    expect(resolveExowattSidebarRowProjectPrefix(base)).toBe("Exowatt");
  });

  it("keeps only the distinguishing last segment of dotted titles", () => {
    expect(
      resolveExowattSidebarRowProjectPrefix({ ...base, projectTitle: "MBX2 · Super Charles" }),
    ).toBe("Super Charles");
    expect(resolveExowattSidebarRowProjectPrefix({ ...base, projectTitle: " · " })).toBe(" · ");
  });

  it("drops the label when the project is already implied", () => {
    expect(resolveExowattSidebarRowProjectPrefix({ ...base, groupByProject: true })).toBeNull();
    expect(resolveExowattSidebarRowProjectPrefix({ ...base, scopedToOneProject: true })).toBeNull();
  });

  it("restores the label for a nested row rendered in another project section", () => {
    expect(
      resolveExowattSidebarRowProjectPrefix({
        ...base,
        groupByProject: true,
        forceCompact: true,
        projectTitle: "MBX2 · Worker project",
      }),
    ).toBe("Worker project");
  });

  it("never labels comfortable cards (they carry the project line already)", () => {
    expect(resolveExowattSidebarRowProjectPrefix({ ...base, density: "comfortable" })).toBeNull();
  });
});
