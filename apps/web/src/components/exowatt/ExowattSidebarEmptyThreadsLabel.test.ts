import { describe, expect, it } from "vite-plus/test";

import { resolveExowattSidebarEmptyThreadsLabel } from "./ExowattSidebarEmptyThreadsLabel";

describe("resolveExowattSidebarEmptyThreadsLabel", () => {
  it("keeps upstream copy when no filter is active", () => {
    expect(resolveExowattSidebarEmptyThreadsLabel("all")).toBe("No threads yet");
  });

  it("explains the active filter instead of claiming the project is empty", () => {
    expect(resolveExowattSidebarEmptyThreadsLabel("running")).toBe("No running threads");
    expect(resolveExowattSidebarEmptyThreadsLabel("needs-attention")).toBe(
      "Nothing needs attention",
    );
    expect(resolveExowattSidebarEmptyThreadsLabel("pinned")).toBe("No pinned threads");
  });
});
