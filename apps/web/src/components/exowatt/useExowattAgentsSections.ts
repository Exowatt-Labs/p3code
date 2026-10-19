import { Schema } from "effect";

import { useLocalStorage } from "../../hooks/useLocalStorage";

const COLLAPSED_SECTIONS_KEY = "t3code:exowatt-agents:collapsed-sections";
const EMPTY: readonly string[] = [];
const COLLAPSED_SECTIONS_SCHEMA = Schema.Array(Schema.String);

export type ExowattAgentsSectionId = "agentwatch" | "my-board";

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
    COLLAPSED_SECTIONS_SCHEMA,
  );
  const collapsedSet = new Set(collapsed);
  const isCollapsed = (id: ExowattAgentsSectionId) => collapsedSet.has(id);
  const toggle = (id: ExowattAgentsSectionId) =>
    setCollapsed((current) =>
      current.includes(id) ? current.filter((key) => key !== id) : [...current, id],
    );
  return { isCollapsed, toggle };
}
