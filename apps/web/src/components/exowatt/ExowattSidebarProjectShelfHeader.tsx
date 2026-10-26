import { useClientSettings } from "../../hooks/useSettings";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";

/**
 * Shelf toggles stay global, but each project shows only its own shelf count.
 * Mirrors upstream's `SidebarSectionHeader` (muted tone, count accessory in the New design).
 */
export function ExowattSidebarProjectShelfHeader(props: {
  readonly shelf: "snoozed" | "settled";
  readonly count: number;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  const redesign = useClientSettings((s) => s.redesignEnabled);
  const collapsedCount = props.expanded ? null : props.count;
  const count = redesign ? props.count : collapsedCount;
  return (
    <li data-thread-selection-safe data-exowatt-project-shelf className="mx-0.5 mt-2 list-none">
      <CollapsibleSectionHeader
        onClick={props.onToggle}
        expanded={props.expanded}
        tone="muted"
        data-testid={`sidebar-${props.shelf}-shelf-toggle`}
        accessory={
          redesign && count !== null ? (
            <span className="font-normal tabular-nums">{count}</span>
          ) : null
        }
      >
        {props.shelf === "snoozed" ? "Snoozed" : "Settled"}
        {!redesign && collapsedCount !== null ? ` (${collapsedCount})` : null}
      </CollapsibleSectionHeader>
    </li>
  );
}
