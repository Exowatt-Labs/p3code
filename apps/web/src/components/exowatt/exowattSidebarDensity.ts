import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";

import type { SidebarThreadSummary } from "../../types";

/** Include legacy single-link PRs when the v2 link list is empty. */
export function exowattCompactPullRequestCount(
  thread: Pick<SidebarThreadSummary, "pullRequests">,
  fallbackPrCount = 0,
): number {
  return visibleThreadPullRequests(thread.pullRequests).length || fallbackPrCount;
}
