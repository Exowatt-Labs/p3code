import { useCallback } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import {
  orderExowattSidebarProjectThreads,
  type ExowattSidebarSortableThread,
} from "../ExowattSidebarThreadSort";

/**
 * One ordering function for the legacy per-project thread tree: filter by the
 * header's thread filter, then sort with the PR #23 modes (pinned first).
 * Archived threads are dropped here so callers pass the raw project list.
 */
export function useExowattSidebarProjectThreadOrder(): <
  T extends ExowattSidebarSortableThread & { readonly archivedAt: string | null },
>(
  threads: readonly T[],
) => T[] {
  const mode = useClientSettings((settings) => settings.exowattSidebarThreadSortMode);
  const filter = useClientSettings((settings) => settings.exowattSidebarThreadFilter);
  return useCallback(
    <T extends ExowattSidebarSortableThread & { readonly archivedAt: string | null }>(
      threads: readonly T[],
    ) =>
      orderExowattSidebarProjectThreads(
        threads.filter((thread) => thread.archivedAt === null),
        { mode, filter },
      ),
    [filter, mode],
  );
}
