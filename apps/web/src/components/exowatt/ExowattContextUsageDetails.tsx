import type { ReactNode } from "react";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { type ContextWindowSnapshotWithCost, formatContextWindowTokens } from "~/lib/contextWindow";
import {
  deriveExowattPromptCache,
  formatContextWindowCost,
  formatExowattCacheHitRate,
} from "./exowattContextUsage";

/**
 * exowatt-context-usage-guard: P3's rows in upstream's context-window hover — the session's
 * estimated cost and last turn's share (Phi), and the latest request's prompt-cache split.
 * Mounted by one line in `ThreadDetailsUsage.tsx` (the Thread details context row's tooltip);
 * renders nothing for providers that report neither, so the row is upstream's.
 */
export function ExowattContextUsageDetails(props: { usage: ContextWindowSnapshotWithCost }) {
  const locale = useFormattingLocale();
  const { usage } = props;
  const cache = deriveExowattPromptCache(usage);
  const showCost = usage.cost != null || usage.costUnpriced === true;
  if (!showCost && cache === null) return null;

  return (
    <div className="flex flex-col gap-0.5 text-2xs leading-4" data-exowatt-context-usage="">
      {usage.cost != null ? (
        <Row label="Est. cost">
          {formatContextWindowCost(usage.cost)}
          {usage.lastTurnCost ? (
            <span className="font-normal">
              {" "}
              · {formatContextWindowCost(usage.lastTurnCost)} last turn
            </span>
          ) : null}
        </Row>
      ) : usage.costUnpriced ? (
        <Row label="Est. cost">
          <span className="font-normal">not priced for this model</span>
        </Row>
      ) : null}
      {cache !== null ? (
        <>
          <Row label="Prompt cache">{formatExowattCacheHitRate(cache.hitRate)} hit</Row>
          <Row label="From cache">{formatContextWindowTokens(cache.cachedTokens, locale)}</Row>
          <Row label="Uncached input">
            {formatContextWindowTokens(cache.uncachedTokens, locale)}
          </Row>
          {cache.outputTokens !== null ? (
            <Row label="Output">{formatContextWindowTokens(cache.outputTokens, locale)}</Row>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function Row(props: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-secondary-label">{props.label}</span>
      <span className="font-medium tabular-nums text-secondary-label">{props.children}</span>
    </div>
  );
}
