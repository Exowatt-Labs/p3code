import { cn } from "~/lib/utils";
import {
  type ContextWindowSnapshot,
  deriveLastRequestCacheHitRate,
  deriveSessionCacheHitRate,
  formatContextWindowTokens,
  formatServedModelName,
  servedModelMatchesRequested,
} from "~/lib/contextWindow";

/**
 * Exowatt: what the thread is really talking to, shown inside the context
 * window meter's hover card: the model the gateway served vs the one
 * requested, the last request's cache read / write / uncached split, and the
 * session-wide hit rate.
 */

export function formatCacheHitRate(value: number | null): string | null {
  if (value === null || !Number.isFinite(value)) return null;
  if (value >= 99.5) return "100%";
  if (value < 10) return `${value.toFixed(1).replace(/\.0$/, "")}%`;
  return `${Math.round(value)}%`;
}

export function resolveModelCacheIndicatorModel(input: {
  readonly usage: ContextWindowSnapshot;
  readonly requestedModelDisplayName: string | null | undefined;
}): {
  readonly label: string | null;
  readonly served: string | null;
  readonly requested: string | null;
  readonly mismatch: boolean;
} {
  const served = formatServedModelName(input.usage.servedModel);
  // The adapter's `requestedModel` is the concrete id Phi asked the gateway
  // for (e.g. `claude-fable-5-1` behind "Phi default"), so it beats the
  // picker's display name whenever it is known.
  const requested =
    formatServedModelName(input.usage.requestedModel) ||
    input.requestedModelDisplayName?.trim() ||
    null;
  const mismatch =
    served !== null &&
    !servedModelMatchesRequested(input.usage.requestedModel ?? requested, input.usage.servedModel);
  return { label: served ?? requested, served, requested, mismatch };
}

/**
 * Whether the chip has anything to show for a snapshot: a served model, or a
 * cache split for the last request (or, failing that, the session totals).
 */
export function shouldShowModelCacheIndicator(usage: ContextWindowSnapshot | null): boolean {
  if (!usage) return false;
  return (
    formatServedModelName(usage.servedModel) !== null ||
    deriveLastRequestCacheHitRate(usage) !== null
  );
}

/**
 * The model / prompt-cache section of the context-window meter's hover card.
 * Renders nothing for threads whose provider reports neither a served model
 * nor cache figures (Claude's snapshot, for one), so the card is as it was.
 */
export function ModelCacheDetails(props: {
  usage: ContextWindowSnapshot;
  requestedModelDisplayName?: string | null | undefined;
}) {
  const { usage, requestedModelDisplayName } = props;
  if (!shouldShowModelCacheIndicator(usage)) {
    return null;
  }
  const lastRate = deriveLastRequestCacheHitRate(usage);
  const sessionRate = deriveSessionCacheHitRate(usage);
  const model = resolveModelCacheIndicatorModel({ usage, requestedModelDisplayName });
  const lastRateLabel = formatCacheHitRate(lastRate);
  const sessionRateLabel = formatCacheHitRate(sessionRate);
  const lastUncached = usage.lastInputTokens ?? null;
  const lastCached = usage.lastCachedInputTokens ?? null;
  const lastWritten = usage.lastCacheWriteTokens ?? null;
  const lastOutput = usage.lastOutputTokens ?? null;
  const hasLastSplit = lastCached !== null || lastUncached !== null || lastWritten !== null;

  return (
    <div
      className="flex flex-col gap-2 border-t border-border/60 pt-2 text-[11px] leading-4"
      data-model-cache-details=""
      data-model-mismatch={model.mismatch ? "true" : undefined}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="font-medium text-muted-foreground text-xs">Model</div>
        {model.served ? (
          <div
            className={cn(
              "truncate font-medium tabular-nums",
              model.mismatch ? "text-warning" : "text-secondary-label",
            )}
          >
            {model.served}
          </div>
        ) : (
          <div className="truncate text-secondary-label">{model.requested ?? "unknown"}</div>
        )}
      </div>
      {model.served ? (
        <div className="flex items-center justify-between gap-3">
          <span className="text-secondary-label">Requested</span>
          <span className="truncate font-medium tabular-nums text-secondary-label">
            {model.requested ?? "unknown"}
          </span>
        </div>
      ) : (
        <div className="text-pretty text-secondary-label">
          The gateway has not said which model answered yet.
        </div>
      )}
      {model.mismatch ? (
        <div className="text-pretty font-medium text-warning">
          The gateway served a different model than the one you picked.
        </div>
      ) : null}

      <div className="mt-1 flex items-center justify-between gap-3">
        <div className="font-medium text-muted-foreground text-xs">Prompt cache</div>
        {lastRateLabel ? (
          <div className="font-medium tabular-nums text-secondary-label">{lastRateLabel} hit</div>
        ) : (
          <div className="text-secondary-label">no data</div>
        )}
      </div>
      {hasLastSplit ? (
        <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 tabular-nums">
          <span className="text-secondary-label">From cache</span>
          <span className="text-end font-medium text-secondary-label">
            {formatContextWindowTokens(lastCached)}
          </span>
          <span className="text-secondary-label">Written to cache</span>
          <span className="text-end font-medium text-secondary-label">
            {formatContextWindowTokens(lastWritten)}
          </span>
          <span className="text-secondary-label">Uncached input</span>
          <span className="text-end font-medium text-secondary-label">
            {formatContextWindowTokens(lastUncached)}
          </span>
          {lastOutput !== null ? (
            <>
              <span className="text-secondary-label">Output</span>
              <span className="text-end font-medium text-secondary-label">
                {formatContextWindowTokens(lastOutput)}
              </span>
            </>
          ) : null}
        </div>
      ) : null}
      {sessionRateLabel !== null ? (
        <div className="flex items-center justify-between gap-3">
          <span className="text-secondary-label">Session average</span>
          <span className="font-medium tabular-nums text-secondary-label">{sessionRateLabel}</span>
        </div>
      ) : null}
      <div className="text-pretty text-secondary-label">
        Figures are for the last request. Cached tokens cost about a tenth of uncached ones.
      </div>
    </div>
  );
}
