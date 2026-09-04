import { ChevronDownIcon, CornerDownRightIcon } from "lucide-react";

import {
  type ExowattRouteSelection,
  type ExowattRouteTarget,
  ROUTE_ALL,
  ROUTE_NEW,
} from "~/lib/exowattRouteDirective";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";

const ALL_VALUE = "all";
const NEW_VALUE = "new";

/** Menu value ↔ selection; thread ids are their own values. */
export function routeSelectionValue(selection: ExowattRouteSelection): string {
  return selection.kind === "thread" ? selection.threadId : selection.kind;
}

export function routeSelectionFromValue(
  value: string,
  connected: ReadonlyArray<ExowattRouteTarget>,
): ExowattRouteSelection {
  if (value === ALL_VALUE) return ROUTE_ALL;
  if (value === NEW_VALUE) return ROUTE_NEW;
  const target = connected.find((candidate) => candidate.threadId === value);
  return target ? { kind: "thread", threadId: target.threadId } : ROUTE_ALL;
}

/** What the trigger reads: the one thing the next message will do. */
export function routeSelectionLabel(
  selection: ExowattRouteSelection,
  connected: ReadonlyArray<ExowattRouteTarget>,
): string {
  switch (selection.kind) {
    case "new":
      return "New thread";
    case "all":
      return connected.length === 0
        ? "New thread"
        : connected.length === 1
          ? (connected[0]?.title ?? "1 thread")
          : `All connected · ${connected.length}`;
    case "thread":
      return (
        connected.find((candidate) => candidate.threadId === selection.threadId)?.title ??
        "New thread"
      );
  }
}

/**
 * One quiet line above the relay's composer: "Route to  All connected · 3 ⌄".
 * Picks where the next message is forwarded. The relay never chooses.
 */
export function ExowattCommandCenterRouteControl({
  connected,
  selection,
  onSelectionChange,
}: {
  readonly connected: ReadonlyArray<ExowattRouteTarget>;
  readonly selection: ExowattRouteSelection;
  readonly onSelectionChange: (selection: ExowattRouteSelection) => void;
}) {
  const label = routeSelectionLabel(selection, connected);
  return (
    <div
      data-command-center-route
      className="flex items-center gap-1.5 px-3 pb-1.5 text-[11px] text-muted-foreground/80"
    >
      <CornerDownRightIcon className="size-3 shrink-0 text-muted-foreground/60" aria-hidden />
      <span className="shrink-0">Route to</span>
      <Menu>
        <MenuTrigger
          aria-label={`Route to: ${label}`}
          className="inline-flex min-w-0 max-w-[60%] cursor-pointer items-center gap-1 rounded-sm px-1 py-0.5 font-medium text-foreground/80 transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="truncate">{label}</span>
          <ChevronDownIcon className="size-3 shrink-0 opacity-60" aria-hidden />
        </MenuTrigger>
        <MenuPopup align="start" side="top" className="min-w-56">
          <MenuRadioGroup
            value={routeSelectionValue(selection)}
            onValueChange={(value) => onSelectionChange(routeSelectionFromValue(value, connected))}
          >
            {connected.length > 0 ? (
              <>
                <MenuRadioItem value={ALL_VALUE}>
                  <span className="flex w-full items-center justify-between gap-3">
                    <span>All connected</span>
                    <span className="text-xs tabular-nums text-muted-foreground">
                      {connected.length}
                    </span>
                  </span>
                </MenuRadioItem>
                <MenuSeparator />
                {connected.map((target) => (
                  <MenuRadioItem key={target.threadId} value={target.threadId}>
                    <span className="truncate">{target.title}</span>
                  </MenuRadioItem>
                ))}
                <MenuSeparator />
              </>
            ) : null}
            <MenuRadioItem value={NEW_VALUE}>New thread</MenuRadioItem>
          </MenuRadioGroup>
        </MenuPopup>
      </Menu>
    </div>
  );
}
