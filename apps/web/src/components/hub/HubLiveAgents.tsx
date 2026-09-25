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
import { ArrowUpRightIcon, BotIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { EXOWATT_SUBAGENT_STATUS_LABELS } from "~/components/ExowattIconStatusIndicator";
import { SubagentIcon } from "~/components/SubagentIcon";
import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

import { HubDisclosure, HubIconTile, HubSection } from "./HubPrimitives";

const MAX_ROWS = 5;

const SUBAGENTS_DESCRIPTION =
  "Helper agents this thread spawned. Running ones first with what they are doing and a timer; finished ones dimmed with their final duration.";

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

function agentLine(agent: RuntimeSubagent): string {
  return agent.progress ?? (agent.lastToolName ? `Using ${agent.lastToolName}` : "Working…");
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
    <span ref={ref} className="shrink-0 text-[.6875rem] tabular-nums text-foreground/80">
      {formatElapsed(startedAt)}
    </span>
  );
}

/** Corner dot on the agent's tile, in theme colour while it runs. */
const STATUS_DOT: Partial<Record<RuntimeSubagent["status"], string>> = {
  running: "bg-primary animate-status-pulse motion-reduce:animate-none",
  pending: "bg-muted-foreground/60",
  waiting: "bg-warning",
  failed: "bg-destructive",
};

function AgentRow({ agent }: { agent: RuntimeSubagent }) {
  const isLive = LIVE_STATUSES.has(agent.status);
  const failed = agent.status === "failed";
  const dot = STATUS_DOT[agent.status];
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <div className={cn("flex items-center gap-2.5 rounded-lg px-1", isLive ? "h-11" : "h-8")}>
            <HubIconTile tone={isLive ? "primary" : failed ? "danger" : "neutral"}>
              <SubagentIcon name={agent.icon} className="size-3.5" />
              {dot ? (
                <span
                  className={cn(
                    "absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-card",
                    dot,
                  )}
                />
              ) : null}
            </HubIconTile>
            <span className="flex min-w-0 flex-1 flex-col">
              <span
                className={cn(
                  "truncate text-xs",
                  isLive ? "font-medium text-foreground" : "text-muted-foreground",
                )}
              >
                {agent.title}
              </span>
              {isLive ? (
                <span className="truncate text-[.6875rem] text-muted-foreground">
                  {agentLine(agent)}
                </span>
              ) : null}
            </span>
            {agent.startedAt ? (
              isLive ? (
                <Elapsed startedAt={agent.startedAt} />
              ) : (
                <span className="shrink-0 text-[.6875rem] tabular-nums text-muted-foreground/60">
                  {formatElapsed(agent.startedAt, agent.completedAt ?? agent.updatedAt)}
                </span>
              )
            ) : null}
          </div>
        }
      />
      <TooltipPopup side="left">
        {agent.title} · {EXOWATT_SUBAGENT_STATUS_LABELS[agent.status]}
      </TooltipPopup>
    </Tooltip>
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
  // A thread that never spawned a helper has nothing to say here.
  if (agents.length === 0) return null;
  const live = agents.filter((agent) => LIVE_STATUSES.has(agent.status)).length;
  const shown = expanded ? agents : agents.slice(0, MAX_ROWS);
  const hidden = agents.length - shown.length;
  return (
    <HubSection
      title="Subagents"
      icon={<BotIcon />}
      description={SUBAGENTS_DESCRIPTION}
      count={live > 0 ? live : agents.length}
      countLabel={live > 0 ? `${live} running` : `${agents.length} finished`}
      countTone={live > 0 ? "primary" : "neutral"}
      action={
        <Button
          className="text-muted-foreground hover:text-foreground"
          onClick={onOpenAgents}
          size="micro"
          variant="ghost"
        >
          View all
          <ArrowUpRightIcon />
        </Button>
      }
    >
      {shown.map((agent) => (
        <AgentRow key={agent.id} agent={agent} />
      ))}
      {hidden > 0 || expanded ? (
        <HubDisclosure onToggle={() => setExpanded((it) => !it)} open={expanded}>
          {expanded ? "Show less" : `${hidden} more`}
        </HubDisclosure>
      ) : null}
    </HubSection>
  );
}
