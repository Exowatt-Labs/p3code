import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";

/** Shelf toggles stay global, but each project shows only its own shelf count. */
export function ExowattSidebarProjectShelfHeader(props: {
  readonly shelf: "snoozed" | "settled";
  readonly count: number;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <li data-thread-selection-safe data-exowatt-project-shelf className="mx-0.5 mt-2 list-none">
      <CollapsibleSectionHeader
        onClick={props.onToggle}
        expanded={props.expanded}
        tone={props.shelf === "snoozed" ? "info" : "muted"}
        data-testid={`sidebar-${props.shelf}-shelf-toggle`}
      >
        {props.expanded
          ? props.shelf === "snoozed"
            ? "Snoozed"
            : "Settled"
          : `${props.shelf === "snoozed" ? "Snoozed" : "Settled"} (${props.count})`}
      </CollapsibleSectionHeader>
    </li>
  );
}
