import type { ThreadPullRequestLink } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { exowattCompactPullRequestCount } from "./exowattSidebarDensity";

describe("exowattCompactPullRequestCount", () => {
  it("uses legacy linked PRs if the v2 link list is empty", () => {
    expect(exowattCompactPullRequestCount({ pullRequests: [] }, 1)).toBe(1);
    expect(exowattCompactPullRequestCount({ pullRequests: [] })).toBe(0);
  });

  it("counts visible v2 links instead of the legacy fallback", () => {
    const link: ThreadPullRequestLink = {
      host: "github.com",
      repository: "acme/web",
      number: 42,
      url: "https://github.com/acme/web/pull/42",
      source: "manual",
      linkedAt: "2026-01-01T00:00:00Z",
      stack: null,
      snapshot: null,
    };
    expect(
      exowattCompactPullRequestCount(
        {
          pullRequests: [link, { ...link, number: 43, url: "https://github.com/acme/web/pull/43" }],
        },
        1,
      ),
    ).toBe(2);
  });
});
