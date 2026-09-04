import { Schema } from "effect";
import { useCallback, useMemo } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";

const COLLAPSED_SECTIONS_KEY = "t3code:exowatt-agents:collapsed-sections";
const EMPTY: readonly string[] = [];

export type ExowattAgentsSectionId = "agentwatch" | "my-board" | "p3-agents";

/**
 * Which stacked sections of /agents are folded. Device-local like the sidebar's
 * collapsed project sections: a viewing preference, not data.
 */
export function useExowattAgentsSections(): {
  readonly isCollapsed: (id: ExowattAgentsSectionId) => boolean;
  readonly toggle: (id: ExowattAgentsSectionId) => void;
} {
  const [collapsed, setCollapsed] = useLocalStorage(
    COLLAPSED_SECTIONS_KEY,
    EMPTY,
    Schema.Array(Schema.String),
  );
  const collapsedSet = useMemo(() => new Set(collapsed), [collapsed]);
  const isCollapsed = useCallback(
    (id: ExowattAgentsSectionId) => collapsedSet.has(id),
    [collapsedSet],
  );
  const toggle = useCallback(
    (id: ExowattAgentsSectionId) =>
      setCollapsed((current) =>
        current.includes(id) ? current.filter((key) => key !== id) : [...current, id],
      ),
    [setCollapsed],
  );
  return { isCollapsed, toggle };
}
