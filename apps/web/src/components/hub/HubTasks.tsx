/**
 * Task stack for the Hub: a progress bar, what the agent is working on now,
 * what is next, and the finished steps folded behind one disclosure. Fed by
 * the normalized `turn.plan.updated` activities (Claude TodoWrite, Codex
 * update_plan, Cursor todos); a provider that never emits a plan gets no
 * section at all.
 */
import type { OrchestrationThreadActivity, TurnId } from "@t3tools/contracts";
import { CircleCheckIcon, CircleDashedIcon, ListChecksIcon, LoaderCircleIcon } from "lucide-react";
import { useMemo, useState } from "react";

import { deriveActivePlanState, planStateFromActivity } from "~/session-logic";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

import { HubDisclosure, HubSection } from "./HubPrimitives";

const COLLAPSED_ROWS = 6;

export interface HubTask {
  step: string;
  status: "pending" | "inProgress" | "completed";
}

/** In-progress first, then completed newest-first, then pending in plan order. */
export function hubTaskStack(
  activities: readonly OrchestrationThreadActivity[],
  latestTurnId: TurnId | null,
): HubTask[] {
  const plan = deriveActivePlanState(activities, latestTurnId ?? undefined);
  if (!plan) return [];
  // First moment each step was seen completed, by activity order. Activities
  // arrive in order already; sorting by createdAt only guards a reconnect.
  const completedOrder = new Map<string, number>();
  let tick = 0;
  for (const activity of activities
    .filter((activity) => activity.kind === "turn.plan.updated")
    .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    for (const step of planStateFromActivity(activity)?.steps ?? []) {
      if (step.status === "completed" && !completedOrder.has(step.step)) {
        completedOrder.set(step.step, tick++);
      }
    }
  }
  const rank = { inProgress: 0, completed: 1, pending: 2 };
  return plan.steps
    .map((step, index) => ({ step, index }))
    .toSorted((a, b) => {
      const byStatus = rank[a.step.status] - rank[b.step.status];
      if (byStatus !== 0) return byStatus;
      if (a.step.status === "completed") {
        return (completedOrder.get(b.step.step) ?? -1) - (completedOrder.get(a.step.step) ?? -1);
      }
      return a.index - b.index;
    })
    .map(({ step }) => ({ step: step.step, status: step.status }));
}

function TaskRow({ task }: { task: HubTask }) {
  if (task.status === "inProgress") {
    return (
      <div className="flex min-h-9 items-start gap-2.5 rounded-lg bg-primary/8 px-2 py-2 text-xs">
        <LoaderCircleIcon className="mt-px size-3.5 shrink-0 animate-spin text-primary" />
        <span className="line-clamp-2 min-w-0 flex-1 font-medium text-foreground">{task.step}</span>
      </div>
    );
  }
  const completed = task.status === "completed";
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <div
            className={cn(
              "flex h-8 items-center gap-2.5 px-2 text-xs",
              completed ? "text-muted-foreground/70" : "text-muted-foreground",
            )}
          >
            {completed ? (
              <CircleCheckIcon className="size-3.5 shrink-0 text-primary/60" />
            ) : (
              <CircleDashedIcon className="size-3.5 shrink-0 text-muted-foreground/50" />
            )}
            <span className="min-w-0 flex-1 truncate">{task.step}</span>
          </div>
        }
      />
      <TooltipPopup className="max-w-72" side="left">
        {task.step}
      </TooltipPopup>
    </Tooltip>
  );
}

export function HubTasks({
  activities,
  latestTurnId,
}: {
  activities: readonly OrchestrationThreadActivity[];
  latestTurnId: TurnId | null;
}) {
  const [expanded, setExpanded] = useState(false);
  const [doneOpen, setDoneOpen] = useState(false);
  const tasks = useMemo(() => hubTaskStack(activities, latestTurnId), [activities, latestTurnId]);
  if (tasks.length === 0) return null;
  const active = tasks.filter((task) => task.status === "inProgress").length;
  // What is left keeps the stack's order (in progress, then pending in plan
  // order); finished steps fold behind one disclosure so they stop competing
  // with the work that is still moving.
  const remaining = tasks.filter((task) => task.status !== "completed");
  const completed = tasks.filter((task) => task.status === "completed");
  const shown = expanded ? remaining : remaining.slice(0, COLLAPSED_ROWS);
  const overflow = remaining.length > COLLAPSED_ROWS;
  const percent = Math.round((completed.length / tasks.length) * 100);
  return (
    <HubSection
      title="Tasks"
      icon={<ListChecksIcon />}
      description="The agent's own plan for this thread: what it is on now, what is next, and what it finished."
      count={active > 0 ? active : undefined}
      countLabel={`${active} in progress`}
      countTone="primary"
      action={
        <span className="text-[.6875rem] tabular-nums text-muted-foreground">
          {completed.length} of {tasks.length} done
        </span>
      }
    >
      <div
        aria-label="Tasks done"
        aria-valuemax={tasks.length}
        aria-valuemin={0}
        aria-valuenow={completed.length}
        className="mx-1 mb-1.5 h-1 overflow-hidden rounded-full bg-foreground/8"
        role="progressbar"
      >
        <div
          className="h-full rounded-full bg-primary transition-[width] duration-500"
          style={{ width: `${percent}%` }}
        />
      </div>
      {shown.map((task) => (
        <TaskRow key={task.step} task={task} />
      ))}
      {overflow ? (
        <HubDisclosure onToggle={() => setExpanded((it) => !it)} open={expanded}>
          {expanded ? "Show less" : `${remaining.length - COLLAPSED_ROWS} more to do`}
        </HubDisclosure>
      ) : null}
      {completed.length > 0 ? (
        <>
          <HubDisclosure onToggle={() => setDoneOpen((it) => !it)} open={doneOpen}>
            {remaining.length === 0 ? `All ${completed.length} done` : `${completed.length} done`}
          </HubDisclosure>
          {doneOpen ? completed.map((task) => <TaskRow key={task.step} task={task} />) : null}
        </>
      ) : null}
    </HubSection>
  );
}
