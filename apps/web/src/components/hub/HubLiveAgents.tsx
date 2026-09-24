/**
 * Abridged roster for the Hub. The Agents surface owns the full fleet view;
 * this is the glance: live agents first with a ticking timer, then the ones
 * that already finished this thread, dimmed with their final duration. It is
 * the only place the Hub lists subagents, so a finished fleet stays visible
 * here instead of moving to Sources.
 */
import type {
  AgentPanelModel,
  RuntimeSubagent,
} from "@t3tools/client-runtime/state/subagentRuntime";
import { BotIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import {
  EXOWATT_SUBAGENT_STATUS_LABELS,
  ExowattStatusLight,
  resolveExowattSubagentStatus,
} from "~/components/ExowattIconStatusIndicator";
import { SubagentIcon } from "~/components/SubagentIcon";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

import { HubSectionHeader } from "./HubPrimitives";

const MAX_ROWS = 6;

const SUBAGENTS_DESCRIPTION =
  "Helper agents this thread spawned. Running ones first with a timer, finished ones dimmed.";

const LIVE_STATUSES = new Set(["running", "waiting", "pending"]);

function allHubAgents(model: AgentPanelModel): readonly RuntimeSubagent[] {
  return [
    ...model.directAgents,
    ...model.workflows.flatMap((group) => [
      group.workflow,
      ...group.phases.flatMap((phase) => phase.members),
    ]),
  ];
}

export function liveHubAgents(model: AgentPanelModel): readonly RuntimeSubagent[] {
  return allHubAgents(model).filter((agent) => LIVE_STATUSES.has(agent.status));
}

/** Live agents first (spawn order), then finished ones newest-first. */
export function hubAgents(model: AgentPanelModel): readonly RuntimeSubagent[] {
  const all = allHubAgents(model);
  const live = all.filter((agent) => LIVE_STATUSES.has(agent.status));
  const done = all
    .filter((agent) => !LIVE_STATUSES.has(agent.status))
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return [...live, ...done];
}

function agentLine(agent: RuntimeSubagent): string | null {
  return agent.progress ?? (agent.lastToolName ? `▸ ${agent.lastToolName}` : null);
}

function formatElapsed(startedAt: string, endedAt?: string | null): string {
  const start = Date.parse(startedAt);
  const end = endedAt ? Date.parse(endedAt) : Date.now();
  if (Number.isNaN(start) || Number.isNaN(end)) return "";
  const seconds = Math.max(0, Math.floor((end - start) / 1000));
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
  const [expanded, setExpanded] = useState(false);
  const agents = useMemo(() => hubAgents(model), [model]);
  const live = agents.filter((agent) => LIVE_STATUSES.has(agent.status)).length;
  if (agents.length === 0) {
    return (
      <section>
        <HubSectionHeader
          title="Subagents"
          icon={<BotIcon />}
          description={SUBAGENTS_DESCRIPTION}
        />
        <p className="px-1.5 py-1 text-xs text-muted-foreground">None yet.</p>
      </section>
    );
  }
  const shown = expanded ? agents : agents.slice(0, MAX_ROWS);
  const hidden = agents.length - shown.length;
  return (
    <section>
      <HubSectionHeader
        title="Subagents"
        icon={<BotIcon />}
        description={SUBAGENTS_DESCRIPTION}
        count={live > 0 ? live : undefined}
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
      {shown.map((agent) => {
        const isLive = LIVE_STATUSES.has(agent.status);
        return (
          <div
            key={agent.id}
            className={cn(
              "flex h-7 items-center gap-2 rounded-md px-1.5",
              isLive ? null : "text-muted-foreground",
            )}
          >
            <SubagentIcon name={agent.icon} className="size-3.5 shrink-0 text-muted-foreground" />
            <ExowattStatusLight
              compact
              label={EXOWATT_SUBAGENT_STATUS_LABELS[agent.status]}
              status={resolveExowattSubagentStatus(agent.status)}
            />
            <span className="min-w-0 shrink-0 max-w-[55%] truncate text-xs">{agent.title}</span>
            <span className="min-w-0 flex-1 truncate font-mono text-[.65rem] text-muted-foreground/70">
              {isLive ? (agentLine(agent) ?? "") : ""}
            </span>
            {agent.startedAt ? (
              isLive ? (
                <Elapsed startedAt={agent.startedAt} />
              ) : (
                <span className="shrink-0 font-mono text-[.65rem] tabular-nums text-muted-foreground/70">
                  {formatElapsed(agent.startedAt, agent.completedAt ?? agent.updatedAt)}
                </span>
              )
            ) : null}
          </div>
        );
      })}
      {hidden > 0 || expanded ? (
        <button
          type="button"
          className="px-1.5 py-0.5 text-[.65rem] text-muted-foreground hover:text-foreground"
          onClick={() => setExpanded((it) => !it)}
        >
          {expanded ? "Show less" : `+${hidden} more`}
        </button>
      ) : null}
    </section>
  );
}
