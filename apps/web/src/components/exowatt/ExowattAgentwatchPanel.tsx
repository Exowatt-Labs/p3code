/**
 * /agents › Agentwatch: who is active on the feads board right now, from the
 * server poller (`exowatt.feads.agentwatch`). One lane per active actor,
 * idle actors folded into a footer line, a stats line, and the dashboard as
 * the only place a bead opens. Renders what `buildAgentwatchView` decides.
 *
 * @module ExowattAgentwatchPanel
 */
import { BotIcon, CircleDashedIcon, UserIcon } from "lucide-react";
import { memo, useMemo } from "react";

import { useExowattFeadsAgentwatch, useExowattFeadsStatus } from "../../hooks/useExowattFeads";
import { useNowMinute } from "../../hooks/useNowMinute";
import {
  buildAgentwatchView,
  formatIdleFooter,
  type ExowattAgentwatchLane,
  type ExowattAgentwatchView,
} from "../../state/exowattFeadsAgentwatch.logic";
import { ExowattIconStatusIndicator } from "../ExowattIconStatusIndicator";
import { ExowattAgentsSectionHeader } from "./ExowattAgentsSectionHeader";
import {
  FeadsUnconfiguredSentence,
  openFeadsLink,
  SectionSentence,
} from "./exowattAgentsSectionParts";
import type { ExowattAgentsSectionId } from "./useExowattAgentsSections";

function KindGlyph({ kind }: { readonly kind: ExowattAgentwatchLane["kind"] }) {
  const className = "size-4 text-muted-foreground";
  if (kind === "human") return <UserIcon className={className} aria-label="Person" />;
  if (kind === "agent") return <BotIcon className={className} aria-label="Agent" />;
  return <CircleDashedIcon className={className} aria-label="Unknown kind" />;
}

const LaneRow = memo(function LaneRow({ lane }: { readonly lane: ExowattAgentwatchLane }) {
  return (
    <li
      data-agentwatch-actor={lane.actor}
      className="grid grid-cols-[1.25rem_minmax(0,1fr)_auto] items-start gap-x-3 rounded-md px-2 py-1.5"
    >
      <ExowattIconStatusIndicator
        status={lane.light}
        label={lane.light === "running" ? "Active now" : "Quiet"}
        className="mt-0.5"
      >
        <KindGlyph kind={lane.kind} />
      </ExowattIconStatusIndicator>

      <div className="min-w-0">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 truncate text-sm font-medium">{lane.displayName}</span>
          {lane.flare ? (
            <span className="min-w-0 truncate text-xs text-muted-foreground">{lane.flare}</span>
          ) : null}
        </div>
        {lane.beads.map((bead) => (
          <button
            key={bead.id}
            type="button"
            onClick={() => openFeadsLink(bead.url)}
            aria-label={`Open ${bead.id} in feads`}
            className="block max-w-full truncate rounded-sm text-left text-xs text-muted-foreground hover:text-foreground focus-visible:text-foreground focus-visible:outline-none"
          >
            {bead.label}
          </button>
        ))}
        {lane.sessionsLabel ? (
          <div className="font-mono text-[.7rem] tabular-nums text-muted-foreground/70">
            {lane.sessionsLabel}
          </div>
        ) : null}
      </div>

      <span className="pt-0.5 text-xs tabular-nums text-muted-foreground">
        {lane.lastSeenLabel}
      </span>
    </li>
  );
});

function StatsLine({ stats }: { readonly stats: NonNullable<ExowattAgentwatchView["stats"]> }) {
  const item = (value: number, singular: string, plural: string) => (
    <span className="whitespace-nowrap">
      <span className="font-medium text-foreground tabular-nums">{value}</span>{" "}
      {value === 1 ? singular : plural}
    </span>
  );
  return (
    <p
      aria-label="Agentwatch stats"
      className="flex flex-wrap items-baseline gap-x-2 px-2 text-xs text-muted-foreground"
    >
      {item(stats.activeAgents, "active agent", "active agents")}
      <span aria-hidden>·</span>
      {item(stats.activeIssues, "active bead", "active beads")}
      <span aria-hidden>·</span>
      {item(stats.sharedDiscussions, "shared discussion", "shared discussions")}
    </p>
  );
}

function AgentwatchBody({ view }: { readonly view: ExowattAgentwatchView }) {
  switch (view.state) {
    case "unconfigured":
      return <FeadsUnconfiguredSentence what="who is on the board" />;
    case "unavailable":
      return (
        <SectionSentence>feads hasn&apos;t enabled Agentwatch for agents yet.</SectionSentence>
      );
    case "waiting":
      return view.error ? (
        <SectionSentence tone="error">feads: {view.error}</SectionSentence>
      ) : (
        <SectionSentence>Waiting for feads…</SectionSentence>
      );
    case "ready": {
      const footer = formatIdleFooter(view);
      return (
        <div className="flex flex-col gap-1">
          {view.stats ? <StatsLine stats={view.stats} /> : null}
          {view.error ? (
            <SectionSentence tone="error">Last poll failed: {view.error}</SectionSentence>
          ) : null}
          {view.lanes.length === 0 ? (
            <SectionSentence>Nobody is active on the board right now.</SectionSentence>
          ) : (
            <ul className="max-h-[45vh] overflow-y-auto overscroll-y-contain">
              {view.lanes.map((lane) => (
                <LaneRow key={lane.actor} lane={lane} />
              ))}
            </ul>
          )}
          {footer ? (
            <p className="px-2 pb-1 text-[11px] text-muted-foreground/70">{footer}</p>
          ) : null}
        </div>
      );
    }
  }
}

export function ExowattAgentwatchPanel({
  collapsed,
  onToggle,
}: {
  readonly collapsed: boolean;
  readonly onToggle: (id: ExowattAgentsSectionId) => void;
}) {
  const { status } = useExowattFeadsStatus();
  // Only subscribe to the feed while the section is open and a token exists;
  // an unconfigured server has nothing to stream and a folded section nothing to show.
  const { snapshot } = useExowattFeadsAgentwatch({
    enabled: !collapsed && status?.configured === true,
  });
  const nowMinute = useNowMinute();
  // Minute-granular clock, also re-read whenever a new snapshot lands so
  // "updated just now" is true the moment it renders.
  const now = useMemo(() => Date.now(), [nowMinute, snapshot]);
  const view = useMemo(
    () => buildAgentwatchView({ status, snapshot, now }),
    [status, snapshot, now],
  );

  return (
    <section aria-label="Agentwatch" data-agentwatch-state={view.state}>
      <ExowattAgentsSectionHeader
        id="agentwatch"
        title="Agentwatch"
        source="feads"
        aside={view.freshnessLabel ?? undefined}
        collapsed={collapsed}
        onToggle={onToggle}
      />
      {collapsed ? null : (
        <div id="exowatt-agents-section-agentwatch" className="pb-2">
          <AgentwatchBody view={view} />
        </div>
      )}
    </section>
  );
}
