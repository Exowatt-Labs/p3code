import { Minimize2Icon } from "lucide-react";
import { useFormattingLocale } from "~/i18n/I18nProvider";

import { type ContextWindowSnapshotWithCost, formatContextWindowTokens } from "~/lib/contextWindow";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { formatContextWindowCompactionMessage } from "../chat/compaction.logic";
import { composerFloatingLayerProps } from "../chat/composerEventScope";
import { ExowattContextUsageDetails } from "./ExowattContextUsageDetails";

/**
 * exowatt-fork-feature composer-context-ring: the context-window ring beside the send button.
 * Upstream dropped its composer meter for Thread details only; P3 keeps the ring as the glanceable
 * "how full is this thread" signal while typing. Mounted by one line in `chat/ChatComposer.tsx`.
 */
export function ExowattContextWindowMeter(props: {
  usage: ContextWindowSnapshotWithCost;
  onCompact?: (() => void) | undefined;
  compactDisabled?: boolean | undefined;
  /** The row under the composer shows the percentage beside the ring. */
  showPercentage?: boolean | undefined;
}) {
  const locale = useFormattingLocale();
  const { usage, onCompact, compactDisabled, showPercentage } = props;
  const usedPercentage = formatPercentage(usage.usedPercentage);
  const normalizedPercentage = Math.max(0, Math.min(100, usage.usedPercentage ?? 0));
  const radius = 9.75;
  // The row variant sits among 14px lucide icons, so it takes lucide's stroke weight.
  const strokeWidth = showPercentage ? 2 : 3;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - normalizedPercentage / 100);
  const usageColor =
    normalizedPercentage > 90
      ? "var(--color-error)"
      : "color-mix(in oklab, var(--color-muted-foreground) 72%, transparent)";
  const label =
    usage.maxTokens != null && usedPercentage
      ? `Context window ${usedPercentage} used`
      : `Context window ${formatContextWindowTokens(usage.usedTokens, locale)} tokens used`;

  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        delay={150}
        closeDelay={onCompact ? 150 : 0}
        render={
          <Button
            size={showPercentage && usedPercentage ? "xs" : "icon-sm"}
            variant="ghost-muted"
            className={cn("shrink-0", !(showPercentage && usedPercentage) && "size-7")}
            aria-label={label}
            data-exowatt-context-ring=""
          >
            <span
              className={cn(
                "relative flex items-center justify-center",
                showPercentage ? "size-3.5" : "size-5",
              )}
            >
              <svg
                viewBox="0 0 24 24"
                className="-rotate-90 absolute inset-0 size-full transform-gpu mx-0!"
                aria-hidden="true"
              >
                <circle
                  cx="12"
                  cy="12"
                  r={radius}
                  fill="none"
                  className="stroke-muted-foreground/24"
                  strokeWidth={strokeWidth}
                />
                <circle
                  cx="12"
                  cy="12"
                  r={radius}
                  fill="none"
                  stroke={usageColor}
                  strokeWidth={strokeWidth}
                  strokeLinecap="round"
                  strokeDasharray={circumference}
                  strokeDashoffset={dashOffset}
                  className="transition-[stroke-dashoffset,stroke] duration-500 ease-out motion-reduce:transition-none"
                />
              </svg>
            </span>
            {showPercentage && usedPercentage ? (
              // A reading, so a step brighter than the row's labels, like Clonk's meters.
              <span aria-hidden="true" className="text-foreground/75 tabular-nums">
                {usedPercentage}
              </span>
            ) : null}
          </Button>
        }
      />
      <PopoverPopup
        {...composerFloatingLayerProps}
        side="top"
        align="end"
        padding="none"
        width="sm"
        className="text-left whitespace-normal"
      >
        <div className="flex flex-col gap-2 p-(--floating-content-inset)">
          <div className="flex items-center justify-between gap-3">
            <div className="font-medium text-muted-foreground text-xs">Context window</div>
            <div className="text-secondary-label text-2xs tabular-nums">
              {usage.maxTokens != null && usedPercentage ? (
                <>
                  <span>{usedPercentage}</span>
                  <span className="mx-1">·</span>
                  <span>
                    {formatContextWindowTokens(usage.usedTokens, locale)}/
                    {formatContextWindowTokens(usage.maxTokens ?? null, locale)}
                  </span>
                </>
              ) : (
                formatContextWindowTokens(usage.usedTokens, locale)
              )}
            </div>
          </div>
          {(usage.maxTokens ?? 0) > 0 ? (
            <div
              className="h-1.5 w-full overflow-hidden rounded-full bg-muted/60"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(normalizedPercentage)}
              aria-label="Context window usage"
            >
              <div
                className="h-full rounded-full transition-[width,background-color] duration-500 ease-out motion-reduce:transition-none"
                style={{ width: `${normalizedPercentage}%`, backgroundColor: usageColor }}
              />
            </div>
          ) : null}
          {(usage.totalProcessedTokens ?? 0) > 0 ? (
            <div className="flex items-center justify-between gap-3 text-2xs leading-4">
              <span className="text-secondary-label">Total processed</span>
              <span className="font-medium tabular-nums text-secondary-label">
                {formatContextWindowTokens(usage.totalProcessedTokens ?? null, locale)}
              </span>
            </div>
          ) : null}
          <ExowattContextUsageDetails usage={usage} />
          {(usage.autoCompactThreshold ?? 0) > 0 ? (
            <div className="text-pretty text-secondary-label text-2xs font-medium">
              {formatContextWindowCompactionMessage(usage.autoCompactThreshold ?? null)}
            </div>
          ) : null}
          {onCompact ? (
            <Button
              size="xs"
              variant="outline"
              className="w-full justify-center"
              disabled={compactDisabled}
              onClick={onCompact}
            >
              <Minimize2Icon aria-hidden="true" />
              Compact context
            </Button>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function formatPercentage(value: number | null): string | null {
  if (value === null || !Number.isFinite(value)) return null;
  if (value < 10) return `${value.toFixed(1).replace(/\.0$/, "")}%`;
  return `${Math.round(value)}%`;
}
