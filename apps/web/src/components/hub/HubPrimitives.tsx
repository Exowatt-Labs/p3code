/**
 * Row and section chrome shared by the Hub's Outputs and Sources lists.
 * Density and tokens follow AgentsPanel/DiffPanel: 3-unit gutters, `text-xs`
 * bodies, `text-[.65rem]` uppercase section labels, no hover animations.
 */
import { CornerUpLeftIcon, PinIcon, PinOffIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

/**
 * Ellipsis at the *start* of the text, so the filename tail of a long path
 * stays readable. RTL flips which end overflows; the LRM bookends keep the
 * separators of an LTR path in their written order inside that RTL box.
 */
export function HubPathText({
  value,
  className,
}: {
  value: string;
  className?: string | undefined;
}) {
  return (
    <span
      className={cn("truncate text-left [direction:rtl]", className)}
    >{`\u200e${value}\u200e`}</span>
  );
}

export function HubSectionHeader({
  title,
  count,
  action,
}: {
  title: string;
  count?: number | undefined;
  action?: ReactNode;
}) {
  return (
    // Sticky so the section a reader is scrolling through keeps saying what it
    // is; the panel header above the scroll area never moves at all.
    <div className="sticky top-0 z-10 flex h-6 items-center gap-2 bg-background px-1.5">
      <span className="text-[.65rem] font-medium uppercase tracking-wider text-muted-foreground">
        {title}
      </span>
      {count === undefined ? null : (
        <span className="font-mono text-[.65rem] tabular-nums text-muted-foreground/70">
          {count}
        </span>
      )}
      <span className="flex-1" />
      {action}
    </div>
  );
}

export function HubGroupLabel({ children }: { children: ReactNode }) {
  return (
    <div className="px-1.5 pt-1 pb-0.5 text-[.65rem] font-medium text-muted-foreground/80">
      {children}
    </div>
  );
}

/**
 * One artifact. The whole row is the primary action; the trailing controls are
 * separate buttons so a click on them never also triggers the row.
 */
export function HubRow({
  icon,
  label,
  detail,
  count,
  pinned,
  onActivate,
  onTogglePin,
  onJump,
  actions,
  title,
  labelIsPath = false,
  detailIsPath = false,
}: {
  icon: ReactNode;
  label: string;
  detail?: string | null | undefined;
  count?: number | undefined;
  pinned?: boolean | undefined;
  onActivate?: (() => void) | undefined;
  onTogglePin?: (() => void) | undefined;
  onJump?: (() => void) | undefined;
  actions?: ReactNode;
  title?: string | undefined;
  /** Truncate the label from the left, for paths. */
  labelIsPath?: boolean;
  detailIsPath?: boolean;
}) {
  return (
    <div
      className={cn(
        "group flex h-7 items-center gap-2 rounded-md px-1.5",
        onActivate ? "hover:bg-accent/60" : null,
      )}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-2 text-left disabled:cursor-default"
              disabled={!onActivate}
              onClick={onActivate}
            >
              <span className="flex size-3.5 shrink-0 items-center justify-center text-muted-foreground">
                {icon}
              </span>
              {labelIsPath ? (
                <HubPathText className="min-w-0 flex-1 text-xs" value={label} />
              ) : (
                <span className="min-w-0 flex-1 truncate text-xs">{label}</span>
              )}
              {detail ? (
                detailIsPath ? (
                  <HubPathText
                    className="max-w-[45%] shrink-0 font-mono text-[.65rem] text-muted-foreground/70"
                    value={detail}
                  />
                ) : (
                  <span className="max-w-[45%] shrink-0 truncate font-mono text-[.65rem] text-muted-foreground/70">
                    {detail}
                  </span>
                )
              ) : null}
            </button>
          }
        />
        <TooltipPopup side="left">{title ?? label}</TooltipPopup>
      </Tooltip>
      {count !== undefined && count > 1 ? (
        <span className="shrink-0 font-mono text-[.65rem] tabular-nums text-muted-foreground/70">
          ×{count}
        </span>
      ) : null}
      {pinned ? (
        <PinIcon aria-label="Pinned" className="size-3 shrink-0 text-muted-foreground" />
      ) : null}
      <span className="flex shrink-0 items-center gap-0.5 opacity-0 focus-within:opacity-100 group-hover:opacity-100">
        {onJump ? (
          <HubIconAction label="Jump to source" onClick={onJump}>
            <CornerUpLeftIcon className="size-3" />
          </HubIconAction>
        ) : null}
        {onTogglePin ? (
          <HubIconAction label={pinned ? "Unpin" : "Pin"} onClick={onTogglePin}>
            {pinned ? <PinOffIcon className="size-3" /> : <PinIcon className="size-3" />}
          </HubIconAction>
        ) : null}
        {actions}
      </span>
    </div>
  );
}

export function HubIconAction({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-label={label}
            className="text-muted-foreground"
            onClick={onClick}
            size="icon-micro"
            variant="ghost"
          >
            {children}
          </Button>
        }
      />
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}
