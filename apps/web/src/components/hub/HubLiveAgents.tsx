/**
 * Abridged roster for the Hub. The Agents surface owns the full fleet view;
 * this is the "is anything running right now" glance at the top of the Hub,
 * with a one-line empty state when nothing is live.
 */
import type {
  AgentPanelModel,
  RuntimeSubagent,
} from "@t3tools/client-runtime/state/subagentRuntime";
import { useEffect, useMemo, useRef } from "react";

import {
  EXOWATT_SUBAGENT_STATUS_LABELS,
  ExowattStatusLight,
  resolveExowattSubagentStatus,
} from "~/components/ExowattIconStatusIndicator";
import { SubagentIcon } from "~/components/SubagentIcon";
import { Button } from "~/components/ui/button";

import { HubSectionHeader } from "./HubPrimitives";

const MAX_ROWS = 4;

const LIVE_STATUSES = new Set(["running", "waiting", "pending"]);

export function liveHubAgents(model: AgentPanelModel): readonly RuntimeSubagent[] {
  const all = [
    ...model.directAgents,
    ...model.workflows.flatMap((group) => [
      group.workflow,
      ...group.phases.flatMap((phase) => phase.members),
    ]),
  ];
  return all.filter((agent) => LIVE_STATUSES.has(agent.status));
}

function agentLine(agent: RuntimeSubagent): string | null {
  return agent.progress ?? (agent.lastToolName ? `▸ ${agent.lastToolName}` : null);
}

function formatElapsed(startedAt: string): string {
  const start = Date.parse(startedAt);
  if (Number.isNaN(start)) return "";
  const seconds = Math.max(0, Math.floor((Date.now() - start) / 1000));
  const minutes = Math.floor(seconds / 60);
  if (minutes === 0) return `${seconds}s`;
  const hours = Math.floor(minutes / 60);
  if (hours === 0) return `${minutes}m`;
  return `${hours}h ${minutes % 60}m`;
}

/** DOM-write ticker, matching AgentsPanel: a live timer costs no React commits. */
function Elapsed({ startedAt }: { startedAt: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const update = () => {
      if (ref.current) ref.current.textContent = formatElapsed(startedAt);
    };
    update();
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, [startedAt]);
  return (
    <span ref={ref} className="shrink-0 font-mono text-[.65rem] tabular-nums text-muted-foreground">
      {formatElapsed(startedAt)}
    </span>
  );
}

export function HubLiveAgents({
  model,
  onOpenAgents,
}: {
  model: AgentPanelModel;
  onOpenAgents: () => void;
}) {
  const live = useMemo(() => liveHubAgents(model), [model]);
  if (live.length === 0) {
    return (
      <section>
        <HubSectionHeader title="Subagents" />
        <p className="px-1.5 py-1 text-xs text-muted-foreground">
          No subagents running. Ones the agent spawns show up here while they work.
        </p>
      </section>
    );
  }
  const shown = live.slice(0, MAX_ROWS);
  const hidden = live.length - shown.length;
  return (
    <section>
      <HubSectionHeader
        title="Subagents"
        count={live.length}
        action={
          <Button
            className="h-5 px-1.5 text-[.65rem] text-muted-foreground"
            onClick={onOpenAgents}
            size="sm"
            variant="ghost"
          >
            Open Agents
          </Button>
        }
      />
      {shown.map((agent) => (
        <div key={agent.id} className="flex h-7 items-center gap-2 rounded-md px-1.5">
          <SubagentIcon name={agent.icon} className="size-3.5 shrink-0 text-muted-foreground" />
          <ExowattStatusLight
            compact
            label={EXOWATT_SUBAGENT_STATUS_LABELS[agent.status]}
            status={resolveExowattSubagentStatus(agent.status)}
          />
          <span className="min-w-0 shrink-0 max-w-[45%] truncate text-xs">{agent.title}</span>
          <span className="min-w-0 flex-1 truncate font-mono text-[.65rem] text-muted-foreground/70">
            {agentLine(agent) ?? ""}
          </span>
          {agent.startedAt ? <Elapsed startedAt={agent.startedAt} /> : null}
        </div>
      ))}
      {hidden > 0 ? (
        <button
          type="button"
          className="px-1.5 py-0.5 text-[.65rem] text-muted-foreground hover:text-foreground"
          onClick={onOpenAgents}
        >
          +{hidden} more
        </button>
      ) : null}
    </section>
  );
}
