import type { ComponentProps, ReactNode } from "react";

import { cn } from "../../lib/utils";
import {
  THREAD_DETAILS_PANEL_CARD_CLASS,
  THREAD_DETAILS_PANEL_HEADING_CLASS,
} from "./threadDetailsPanelStyles";

/** One floating card of sections; it hides while none of its sections has content. */
export function ThreadDetailsGroup({ children }: { children: ReactNode }) {
  return (
    <div
      data-thread-details-group
      className={cn(
        THREAD_DETAILS_PANEL_CARD_CLASS,
        "not-has-[>section>:last-child:not(:empty)]:hidden",
      )}
    >
      {children}
    </div>
  );
}

export function ThreadDetailsSection({
  headingId,
  title,
  actions,
  separated = true,
  showHeading = true,
  count,
  children,
  ...props
}: Omit<ComponentProps<"section">, "className" | "style" | "title" | "aria-labelledby"> & {
  headingId: string;
  title: string;
  /** Shown beside the title, like the size of an agent team. */
  count?: number | undefined;
  actions?: ReactNode;
  separated?: boolean;
  showHeading?: boolean;
}) {
  return (
    <section
      {...props}
      aria-labelledby={showHeading ? headingId : undefined}
      aria-label={showHeading ? undefined : title}
      // A row can still render nothing (a fresh draft quiets Git actions), so an empty section
      // collapses, and a divider only follows a section that has content. Unruled sections in
      // one card read as one list.
      className={cn(
        "px-1.5 py-1 has-[>div:last-child:empty]:hidden",
        separated
          ? "border-border/65 [section:not(:has(>div:last-child:empty))~&]:border-t"
          : "[section:not(:has(>div:last-child:empty))~&]:-mt-1 [section:not(:has(>div:last-child:empty))~&]:pt-0",
      )}
    >
      <div
        className={cn(
          "flex min-h-7 min-w-0 items-center justify-between gap-2 ps-2 pe-1",
          !showHeading && "hidden",
        )}
      >
        <h3 id={headingId} className={THREAD_DETAILS_PANEL_HEADING_CLASS}>
          {title}
          {count === undefined ? null : (
            <>
              {" "}
              <span className="ms-0.5 font-normal tracking-normal tabular-nums">{count}</span>
            </>
          )}
        </h3>
        {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}
