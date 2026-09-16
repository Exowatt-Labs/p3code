import { Schema } from "effect";
import { useCallback, useMemo } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";

const COLLAPSED_RELATIONSHIPS_KEY = "t3code:sidebar:exowatt-collapsed-relationships";
const EMPTY: readonly string[] = [];

/** Device-local disclosure state for relationship parents in the sidebar. */
export function useExowattSidebarCollapsedRelationships(): {
  readonly collapsedRelationshipKeys: ReadonlySet<string>;
  readonly toggleRelationshipCollapsed: (threadKey: string) => void;
} {
  const [collapsed, setCollapsed] = useLocalStorage(
    COLLAPSED_RELATIONSHIPS_KEY,
    EMPTY,
    Schema.Array(Schema.String),
  );
  const collapsedRelationshipKeys = useMemo(() => new Set(collapsed), [collapsed]);
  const toggleRelationshipCollapsed = useCallback(
    (threadKey: string) =>
      setCollapsed((current) =>
        current.includes(threadKey)
          ? current.filter((key) => key !== threadKey)
          : [...current, threadKey],
      ),
    [setCollapsed],
  );
  return { collapsedRelationshipKeys, toggleRelationshipCollapsed };
}
