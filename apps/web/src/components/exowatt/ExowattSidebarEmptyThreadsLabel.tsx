import type { ExowattSidebarThreadFilter } from "@t3tools/contracts/settings";

import { useClientSettings } from "~/hooks/useSettings";

export function resolveExowattSidebarEmptyThreadsLabel(filter: ExowattSidebarThreadFilter): string {
  switch (filter) {
    case "all":
      return "No threads yet";
    case "running":
      return "No running threads";
    case "needs-attention":
      return "Nothing needs attention";
    case "pinned":
      return "No pinned threads";
  }
}

/**
 * Empty-state copy for a project's thread list that explains an active header
 * filter instead of claiming the project has no threads.
 */
export function ExowattSidebarEmptyThreadsLabel() {
  const filter = useClientSettings((settings) => settings.exowattSidebarThreadFilter);
  return (
    <span data-exowatt-sidebar-filter-empty={filter === "all" ? undefined : filter}>
      {resolveExowattSidebarEmptyThreadsLabel(filter)}
    </span>
  );
}
