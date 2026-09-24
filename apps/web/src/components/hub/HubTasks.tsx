/**
 * Task stack for the Hub: what the agent is working on now, then what it
 * finished, newest first, trailing off into a fade. Fed by the normalized
 * `turn.plan.updated` activities (Claude TodoWrite, Codex update_plan, Cursor
 * todos); a provider that never emits a plan gets no section at all.
 */
import type { OrchestrationThreadActivity, TurnId } from "@t3tools/contracts";
import { CheckIcon, CircleDashedIcon, ListChecksIcon, LoaderCircleIcon } from "lucide-react";
import { useMemo, useState } from "react";

import { deriveActivePlanState, planStateFromActivity } from "~/session-logic";
import { cn } from "~/lib/utils";

import { HubSectionHeader } from "./HubPrimitives";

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

function TaskIcon({ status }: { status: HubTask["status"] }) {
  if (status === "inProgress") {
    return <LoaderCircleIcon className="size-3 shrink-0 animate-spin text-primary" />;
  }
  if (status === "completed") {
    return <CheckIcon className="size-3 shrink-0 text-muted-foreground" />;
  }
  return <CircleDashedIcon className="size-3 shrink-0 text-muted-foreground/60" />;
}

export function HubTasks({
  activities,
  latestTurnId,
}: {
  activities: readonly OrchestrationThreadActivity[];
  latestTurnId: TurnId | null;
}) {
  const [expanded, setExpanded] = useState(false);
  const tasks = useMemo(() => hubTaskStack(activities, latestTurnId), [activities, latestTurnId]);
  if (tasks.length === 0) return null;
  const active = tasks.filter((task) => task.status === "inProgress").length;
  const done = tasks.filter((task) => task.status === "completed").length;
  const overflow = tasks.length > COLLAPSED_ROWS;
  const shown = expanded ? tasks : tasks.slice(0, COLLAPSED_ROWS);
  return (
    <section>
      <HubSectionHeader
        title="Tasks"
        icon={<ListChecksIcon />}
        description="The agent's own plan for this thread: what it is on now, then what it finished."
        count={active > 0 ? active : undefined}
        action={
          <span className="font-mono text-[.65rem] tabular-nums text-muted-foreground/70">
            {done}/{tasks.length} done
          </span>
        }
      />
      <div
        className={cn(
          overflow && !expanded
            ? "[mask-image:linear-gradient(to_bottom,black_45%,transparent_100%)]"
            : null,
        )}
      >
        {shown.map((task) => (
          <div
            key={task.step}
            className={cn(
              "flex min-h-7 items-center gap-2 rounded-md px-1.5 py-1 text-xs",
              task.status === "inProgress" ? "font-medium" : "text-muted-foreground",
              task.status === "pending" ? "text-muted-foreground/60" : null,
            )}
          >
            <TaskIcon status={task.status} />
            <span
              className={cn(
                "min-w-0 flex-1 truncate",
                task.status === "completed" ? "line-through decoration-muted-foreground/40" : null,
              )}
            >
              {task.step}
            </span>
          </div>
        ))}
      </div>
      {overflow ? (
        <button
          type="button"
          className="px-1.5 py-0.5 text-[.65rem] text-muted-foreground hover:text-foreground"
          onClick={() => setExpanded((it) => !it)}
        >
          {expanded ? "Show less" : `+${tasks.length - COLLAPSED_ROWS} more`}
        </button>
      ) : null}
    </section>
  );
}
